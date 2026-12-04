/**
 * 输入框旁的模型选择器（上游 `ui-model-selection` client 半）**在装配里接上了没有**。
 *
 * 这一条守的是本包那一行（`ModelSelectionSlots`）的接线，不是上游的选择器逻辑（上游自己的
 * `tests/` 覆盖目录/座位/弹层的状态机）。判据三条：
 *
 * 1. `conversation.input.model` 座位注册出来（选择器「出现」的结构判据；`/model` 弹层在
 *    本装配里由 `commandUi` 空面收下，不渲染——所以座位是唯一上屏入口）；
 * 2. 座位的目录来自 `session/modelCatalog` 的**真 wire 帧**（没有可选项就是这个缺口）；
 * 3. 选中走 `session/selectModel` 的真 wire 帧（「选完不保存」就是这个缺口）。
 *
 * 替身只有三处，都在**接缝外侧**：传输（`MockHost` 给 wire 应答与帧）、`ClientConnection`（换代由它推进）、
 * 兄弟域端口（`locale` / `commandUi`）。`RemoteDefault` 的分派与 `remote.session` 的发布、
 * `SessionEndpointClient`、上游那一行、它建的 `ctx.modelDirectories`、`ModelDirectory` 都是真实现。
 */
import { bootstrapApplication, Injectable, without } from "@morlay/zephyr";
import {
  ClientConnection,
  ClientConnectionDefault,
  ConfigFormsInMemory,
  provideClientChain,
  provideTheme,
  Slots,
} from "@morlay/zephyr-app/client";
import { CommandUi } from "@morlay/dsh-command/ui";
import { SessionId } from "@morlay/dsh-session/endpoint";
import type { PropsRenderSlots } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { ReactNode } from "react";
import { SessionController } from "../../contract/index.ts";
import { provideSessionsStore } from "../sessions.provide.ts";
import { MockHost, MockHostTransport, type MockStreams } from "@morlay/zephyr-app/testing";
import {
  arrayFieldOf,
  booleanFieldOf,
  isRecord,
  recordFieldOf,
  stringFieldOf,
} from "../../__tests__/support/wire.ts";

import { describe, expect, test } from "@morlay/dsh-conversation/testing";
import { ModelSelectionSlots } from "../model-selection-slots.ts";
import { SubagentsEndpointClient } from "@morlay/dsh-agent/ui";

/** 宿主的目录帧：两个 provider 分组，`a/m1` 是当前选择。 */
const CATALOG = {
  default: { provider: "a", model: "m1" },
  routableProviders: ["a", "b"],
  groups: [
    {
      id: "a",
      name: "Provider A",
      models: [
        { id: "m1", name: "M1" },
        { id: "m2", name: "M2" },
      ],
    },
    { id: "b", name: "Provider B", models: [{ id: "x1", name: "X1" }] },
  ],
  failures: [],
};

/** 一次 remote 调用的记录（断言「走的是哪条 wire」用）。 */
interface Call {
  readonly endpoint: string;
  readonly payload: unknown;
}

/** 宿主 `session/control` 的一个订阅者（真宿主 `SessionControlController.streams` 同形）。 */
interface ControlSubscriber {
  readonly pending: unknown[];
  wake?: (() => void) | undefined;
}

/**
 * 宿主的 `session/control` 广播面。
 *
 * 真宿主是**广播**（`SessionControlController.streams` 逐条 push）：本行与 `Projections` 行各开一条流，
 * 两边都该收到同一帧。共用一条队列会让帧只落到其中一个订阅者手里——那是 mock 宿主的错。
 */
class ControlHost {
  /** 累计开过几条流：换代后旧流被客户端 abort、新流开起来，判「有没有重开」看累计数。 */
  opens = 0;

  private readonly subscribers = new Set<ControlSubscriber>();

  /**
   * @param baselineOf - 基线帧里 `snapshot(session).values` 的内容（缺省的投影值随用例变）。
   */
  constructor(private readonly baselineOf: () => Record<string, unknown>) {}

  /** 流式端点（`MockStreams` 的 handler：第一参是 wire 载荷，第二参是调用方的 `signal`）。 */
  readonly handler = (_payload: unknown, signal: AbortSignal): AsyncIterable<unknown> =>
    this.frames(signal);

  /**
   * 可控的帧流：先给一条基线（客户端投影 store 的种子），之后按 {@link pushFrame} 逐帧吐。
   * @param signal - 订阅方（会话行 / 投影行）的中断信号。
   * @returns 帧流。
   */
  private async *frames(signal: AbortSignal): AsyncIterable<unknown> {
    this.opens += 1;
    const subscriber: ControlSubscriber = { pending: [] };
    this.subscribers.add(subscriber);
    // 基线与真宿主同形：宿主 `snapshot(session).values` 里每个已注册投影都有一项（含 `modelSelection`）。
    // 少了这个键，上游 `ModelDirectory.syncInputs` 会判 `projected === undefined` → 永远 `loading`。
    yield {
      type: "baseline",
      value: { projections: { s1: { asOfSeq: -1, values: this.baselineOf() } } },
    };
    while (!signal.aborted) {
      const frame = subscriber.pending.shift();
      if (frame !== undefined) {
        yield frame;
        continue;
      }
      await new Promise<void>((resolve) => {
        subscriber.wake = resolve;
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      subscriber.wake = undefined;
    }
    this.subscribers.delete(subscriber);
  }

  /** 当前打开的订阅数（用例据此确认「流已开、推帧不会丢」）。 */
  get subscriberCount(): number {
    return this.subscribers.size;
  }

  /**
   * 往所有在途 `control` 流推一帧（模拟宿主广播）。
   * @param frame - 一帧 `SessionControlFrame`。
   */
  pushFrame(frame: unknown): void {
    for (const subscriber of this.subscribers) {
      subscriber.pending.push(frame);
      subscriber.wake?.();
    }
  }
}

/** 连接替身：`generation` 可推进，用来验「换代后重开 `session/control`」。 */
@Injectable()
class FakeConnection extends ClientConnection {
  readonly interactions = "none" as const;

  private id = 1;

  private readonly listeners = new Set<() => void>();

  readonly generation = {
    getSnapshot: () => ({ id: this.id, host: { home: "" } }),
    subscribe: (listener: () => void) => {
      this.listeners.add(listener);
      return () => {
        this.listeners.delete(listener);
      };
    },
  };

  /** 推进一代（模拟重连：旧 socket 上的流全断）。 */
  bump(): void {
    this.id += 1;
    // 监听者在回调里可能退订：按快照迭代（`Set` 的迭代器会看到删除）。
    for (const listener of Array.from(this.listeners)) listener();
  }

  readonly isLoopback = true;

  readonly state = { getSnapshot: () => "connected" as const, subscribe: () => () => {} };

  readonly openWebSocket = (): WebSocket => {
    throw new Error("本 spec 只换传输（MockHost），不建真 socket");
  };

  readonly registerGenerationSource = () => () => {};

  readonly rpc = { call: async () => ({ ok: true as const, value: undefined }) };

  reconnect(): void {}

  readonly start = () => ({ stop: () => {} });
}

/** 等条件成立（上游注册是异步的：`slots.inject` 等位置声明、目录加载等宿主帧）。 */
async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  for (let waited = 0; !check() && waited < timeoutMs; waited += 10) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * 起这一行：真 `Slots`（`provideRenderer`）+ 真 `RemoteDefault` + 真上游行 + 接缝外侧的三个替身。
 * @param options - `baselineValues` 是 `session/control` 基线里该会话的投影值
 *   （缺省给含 `modelSelection` 的那份；给 `{}` 可模拟「目录先建、投影键还没到」）。
 * @returns 应用、`Slots`、mock 宿主的两块面（wire 调用记录与 control 广播）与卸载函数。
 */
async function boot(options: { baselineValues?: Record<string, unknown> } = {}): Promise<{
  app: Awaited<ReturnType<typeof bootstrapApplication>>;
  slots: Slots;
  calls: Call[];
  control: ControlHost;
  dispose: () => Promise<void>;
}> {
  const calls: Call[] = [];
  const control = new ControlHost(
    () => options.baselineValues ?? { modelSelection: { lastUsed: null, next: null } },
  );
  const streams: MockStreams = { "session/control": control.handler };
  const host = new MockHost(
    {
      // 目录行（真 `SessionEndpointClient` 转发上来）：座位按会话读，所以只给这一条。
      "session/list": () => ({
        items: [
          {
            sessionId: "s1",
            id: "s1",
            title: "只有这一条",
            displayTitle: "只有这一条",
            cwd: "/tmp",
            running: false,
            retainedBy: {},
            blank: false,
            updatedAt: 0,
          },
        ],
      }),
      // 宿主给的目录（wire 上是裸值，`RemoteDefault` 自己包成 `{ ok, value }`）。
      "session/modelCatalog": () => CATALOG,
      "session/selectModel": (payload) => {
        calls.push({ endpoint: "session/selectModel", payload });
        return { selected: { provider: "a", model: "m2" } };
      },
    },
    streams,
  );
  const app = await bootstrapApplication({
    providers: [
      // 真 client 链（`Remote` / `Slots` / `Locale` 都是真实现）：只把连接面换成本 spec 的
      // `FakeConnection`（接缝外侧：socket 代由用例推进，真做要真服务端）。
      ...provideClientChain(without(ClientConnectionDefault)),
      // `ui-theme` 在 apply 期同步读 `configForms`，所以「真 configForms → theme」这个顺序由装配面写出来。
      ConfigFormsInMemory,
      ...provideTheme(),
      FakeConnection,
      // 换装行排在消费方之前：装配期的首帧请求也走 mock 宿主。
      { provide: MockHost, useValue: host },
      MockHostTransport,
      // 真客户端会话行：`control` 流由它消费、投影面由它维护——本用例判的就是这一层。
      ...provideSessionsStore(),
      // `/model` 弹层注册进命令 UI：座位不用它，但本行注入它，缺了装配期就报。
      {
        provide: CommandUi,
        useFactory: () => ({
          register: () => () => {},
          decorate: () => () => {},
          dismiss: () => {},
        }),
      },
      // 座位的目录服务（上游 `ModelDirectoryResolver`）inject `remote.subagents`（alpha.3 起：子代理也能换模型），
      // 而这个名字要靠 `SubagentsEndpointClient` 把组挂上——真装配里它在 `conversation-ui.provide.ts` 里。
      SubagentsEndpointClient,
      ModelSelectionSlots,
    ],
    timeoutMs: 8_000,
  });
  // 座位是**按会话**注册的（`scope: 'session'`）：目录行要求会话有 scope 与 binding，
  // 所以先把这条会话拉进目录并 retain 物化 scope（与真机上侧栏选会话同一步）。
  const sessions = app.get(SessionController);
  await sessions.refresh();
  sessions.retain(SessionId("s1"), { source: "gateway" });
  return { app, slots: app.get(Slots), calls, control, dispose: () => app.dispose() };
}

/** 座位注册项交给渲染器的业务面（`ModelSelectInjected`）。 */
interface SeatInjected {
  readonly available: boolean;
  readonly directory: {
    getSnapshot(): {
      readonly status: string;
      /** 目录当前选中的模型（座位显示的就是它）。 */
      readonly current?: { readonly provider: string; readonly model: string } | null;
      readonly groups: readonly {
        readonly id: string;
        readonly models: readonly { readonly id: string }[];
      }[];
    };
  };
  readonly load: () => void;
  // 上游 `ModelSelectInjected.select` 接受完整的 `ModelSelection`（含 `reasoningEffort`）：
  // 强度是会话级选择的一部分，不是"另一次设置"。
  readonly select: (selection: {
    provider: string;
    model: string;
    reasoningEffort?: string;
  }) => Promise<{ ok: boolean }>;
}


/**
 * 探针组件：占住 `root` 并声明座位。本 spec 只判「位置真的声明出来了」，不渲染座位自身，
 * 但 `register` 的 `RendersCheck` 要的正是「组件真的消费了它声明的子位置」——所以照坐位的形状读一次。
 * @param props - 声明了 `conversation.input.model` 的 owner 面。
 * @returns 子位置（本 spec 不渲染）。
 */
function probeRoot(props: PropsRenderSlots<"conversation.input.model">): ReactNode {
  return props.renderSlot("conversation.input.model", { locked: true });
}
/**
 * 把座位的位置声明出来并等它注册（声明来自 `ui-conversation` 的 `conversation.composer.bar` children；
 * 这里只装渲染面，所以按下游那行的同一形状声明一次——位置没声明时 `slots.inject` 会一直等）。
 * @param slots - 真 `Slots`。
 * @returns 座位的 `inject` 工厂与撤销声明用的函数。
 */
async function seatOf(slots: Slots): Promise<{ injected: SeatInjected; undo: () => void }> {
  // 位置声明照下游那行同形写；`register` 的重载按 `SlotMap` 收窄，不需要 `as never`。
  const undo = slots.register(
    {
      name: "root",
      children: { "conversation.input.model": { kind: "single", scope: "session" } },
    },
    probeRoot,
  );
  await until(() => slots.entries("conversation.input.model").length > 0);
  const entry = slots.entries("conversation.input.model")[0];
  if (entry?.inject === undefined) throw new Error("座位注册项必须带上游那一行的 inject 工厂");
  // 上游把 `inject` 的入参**按类型擦掉**了（`(...args: never[]) => …`），所以要按渲染器的方式动态调：
  // 座位拿到的是会话身份（wire 上就是字符串，品牌在这里铸一次）。
  const face: unknown = Reflect.apply(entry.inject, undefined, [SessionId("s1")]);
  return { injected: seatInjectedOf(face), undo };
}

/**
 * 座位注入面的**收窄**：`StoredEntry.inject` 的返回值是类型擦除后的裸表（`Record<string, unknown>`），
 * 这里按本 spec 用到的四个成员判一次，缺一个就抛——不 `as` 一个手抄的形状。
 * @param face - `inject(...)` 的返回值。
 * @returns 座位注入面。
 */
function seatInjectedOf(face: unknown): SeatInjected {
  if (!isRecord(face)) throw new Error("座位注入面不是一张表");
  const available: unknown = face.available;
  const directory: unknown = face.directory;
  const load: unknown = face.load;
  const select: unknown = face.select;
  if (
    typeof available !== "boolean" ||
    !isRecord(directory) ||
    typeof load !== "function" ||
    typeof select !== "function"
  ) {
    throw new Error("座位注入面不完整：`available` / `directory` / `load` / `select` 都得在");
  }
  const snapshot = directory.getSnapshot;
  if (typeof snapshot !== "function") throw new Error("座位目录缺 `getSnapshot`");
  return {
    available,
    directory: { getSnapshot: () => directoryStateOf(snapshot.call(directory)) },
    // `load` / `select` 原样转（`select` 的结果收窄成 `{ ok }`）。
    load: () => {
      load();
    },
    select: async (selection) => {
      const settled: unknown = await select(selection);
      return { ok: booleanFieldOf(settled, "ok") === true };
    },
  };
}

/**
 * 座位目录的快照面（只取本 spec 断言的三层）。
 * @param value - `getSnapshot()` 的返回值。
 * @returns 目录状态。
 */
function directoryStateOf(value: unknown): ReturnType<SeatInjected["directory"]["getSnapshot"]> {
  const status = stringFieldOf(value, "status") ?? "";
  const groups = (arrayFieldOf(value, "groups") ?? []).map((group) => ({
      id: stringFieldOf(group, "id") ?? "",
      models: (arrayFieldOf(group, "models") ?? []).map((model) => ({
        id: stringFieldOf(model, "id") ?? "",
      })),
    }));
  const current = recordFieldOf(value, "current");
  return {
    status,
    groups,
    current:
      current === undefined
        ? null
        : { provider: stringFieldOf(current, "provider") ?? "", model: stringFieldOf(current, "model") ?? "" },
  };
}
// 这一组的**被测面**是「数据一到，座位就跟」：
//
// - 座位（上游 `conversation.input.model`）读的是**每会话一份**的 `ModelDirectory`，
//   它的 `current` 来自 `binding().session.projections.faceOf('modelSelection')`；
// - 那条投影面只由客户端会话行（`SessionControllerDefault`）消费的 `session/control` 流喂养；
// - 所以「切了模型没反应、刷新才好」只可能断在三处之一：流没开、帧没喂、目录不跟。
//   四条用例分别钉：座位注册、目录来源与选中载荷、帧到座位、以及**换代后重开流**。
//
// mock 宿主的边界：wire 那一端的应答与帧（`ControlHost` 是**广播**式的，与宿主
// `SessionControlController` 同形），换代由 `FakeConnection` 推进——客户端自己 abort 旧流再重开。
describe("模型选择器那一行接上了没有", { timeout: 15_000 }, () => {
  test("`conversation.input.model` 座位注册出来（输入框旁的选择器就靠它上屏）", async () => {
    const { slots, dispose } = await boot();
    try {
      // 位置声明照下游那行同形写；`register` 的重载按 `SlotMap` 收窄，不需要 `as never`。
      const undo = slots.register(
        {
          name: "root",
          children: { "conversation.input.model": { kind: "single", scope: "session" } },
        },
        probeRoot,
      );
      try {
        await until(() => slots.entries("conversation.input.model").length > 0);
        expect(
          slots.entries("conversation.input.model").length,
          "座位没注册 = 输入框旁不会出现模型选择器",
        ).toBeGreaterThan(0);
      } finally {
        undo();
      }
    } finally {
      await dispose();
    }
  });

  test("目录来自 `session/modelCatalog`，选中走 `session/selectModel`", async () => {
    const { slots, calls, dispose } = await boot();
    try {
      const { injected, undo } = await seatOf(slots);
      try {
        expect(injected.available, "普通会话必须允许模型选择").toBe(true);
        injected.load();
        await until(() => injected.directory.getSnapshot().status === "ready");
        const state = injected.directory.getSnapshot();
        expect(state.status, "目录没走到 ready = 座位一直转圈").toBe("ready");
        // 「选项」就是这份目录展开的 provider/model：分组为空时选择器里没有可选项。
        expect(
          state.groups.flatMap((group) => group.models.map((model) => `${group.id}/${model.id}`)),
          "座位里没有可选项 = 目录没接上",
        ).toEqual(["a/m1", "a/m2", "b/x1"]);
        const result = await injected.select({ provider: "a", model: "m2" });
        expect(result.ok, "选中必须被宿主接受").toBe(true);
        const select = calls.filter((call) => call.endpoint === "session/selectModel");
        expect(select, "选中必须落到 `session/selectModel` 这条 wire 上").toHaveLength(1);
        const request = recordFieldOf(recordFieldOf(select[0]?.payload, "args"), "request");
        expect(request, "要能读到那条 wire 调用的载荷").toBeDefined();
        expect(request).toMatchObject({
          sessionId: "s1",
          provider: "a",
          model: "m2",
        });
      } finally {
        undo();
      }
    } finally {
      await dispose();
    }
  });

  test("宿主推来 `modelSelection` 投影帧后，座位**立即**显示新模型（不许等刷新）", async () => {
    const { slots, control, dispose } = await boot();
    try {
      const { injected, undo } = await seatOf(slots);
      try {
        injected.load();
        await until(() => injected.directory.getSnapshot().status === "ready");
        expect(injected.directory.getSnapshot().current, "帧之前显示的是目录默认").toMatchObject({
          provider: "a",
          model: "m1",
        });
        await until(() => control.subscriberCount > 0);
        // 宿主 `agent.model.select` 落的就是这一条事件 → `session/control` 的这一帧。
        control.pushFrame({
          type: "projection",
          sessionId: "s1",
          seq: 1,
          changes: [
            {
              key: "modelSelection",
              val: { lastUsed: null, next: { provider: "b", model: "x1" } },
            },
          ],
        });
        await until(() => injected.directory.getSnapshot().current?.model === "x1");
        expect(
          injected.directory.getSnapshot().current,
          "投影帧到了座位却不跟 = 用户看到的就是「切了没反应，刷新才好」",
        ).toMatchObject({ provider: "b", model: "x1" });
      } finally {
        undo();
      }
    } finally {
      await dispose();
    }
  });

  test("座位先建、投影键后到：目录也要跟上（不是只认建目录那一刻的快照）", async () => {
    // 这一条钉的是候选 A 的机理：基线与帧都来得**晚于**目录构造时，
    // 目录持有的 `binding.session.projections.faceOf('modelSelection')` 会不会跟着更新。
    const { slots, control, dispose } = await boot({ baselineValues: {} });
    try {
      const { injected, undo } = await seatOf(slots);
      try {
        injected.load();
        // 此刻投影键还没到：目录只能停在 loading（上游语义：缺键 = 还不知道选了什么）。
        await until(() => injected.directory.getSnapshot().status === "ready", 300);
        await until(() => control.subscriberCount > 0);
        control.pushFrame({
          type: "projection",
          sessionId: "s1",
          seq: 1,
          changes: [
            {
              key: "modelSelection",
              val: { lastUsed: null, next: { provider: "b", model: "x1" } },
            },
          ],
        });
        await until(() => injected.directory.getSnapshot().status === "ready");
        expect(
          injected.directory.getSnapshot().current,
          "投影键晚到，目录也必须跟上（否则「刷新才有效」）",
        ).toMatchObject({ provider: "b", model: "x1" });
      } finally {
        undo();
      }
    } finally {
      await dispose();
    }
  });

  test("换连接代之后重开 `session/control`：重连过的界面也要跟着宿主更新", async () => {
    const { app, slots, control, dispose } = await boot();
    try {
      const { injected, undo } = await seatOf(slots);
      try {
        injected.load();
        await until(() => injected.directory.getSnapshot().status === "ready");
        await until(() => control.subscriberCount > 0);
        const opened = control.opens;

        // 换代：客户端自己 abort 旧流再重开（真机上就是重连 / HMR）。
        app.get(FakeConnection).bump();
        await until(() => control.opens > opened);
        expect(
          control.opens,
          "换代后必须重开 control 流（不重开 = 重连过的界面冻在旧值，刷新才好）",
        ).toBeGreaterThan(opened);

        control.pushFrame({
          type: "projection",
          sessionId: "s1",
          seq: 2,
          changes: [
            {
              key: "modelSelection",
              val: { lastUsed: null, next: { provider: "a", model: "m2" } },
            },
          ],
        });
        await until(() => injected.directory.getSnapshot().current?.model === "m2");
        expect(
          injected.directory.getSnapshot().current,
          "重开的流也要把帧喂到座位（否则重连之后模型选择又不动了）",
        ).toMatchObject({ provider: "a", model: "m2" });
      } finally {
        undo();
      }
    } finally {
      await dispose();
    }
  });

  test("选强度也走 `session/selectModel`，且把 `reasoningEffort` 带进载荷", async () => {
    const { slots, calls, dispose } = await boot();
    try {
      const { injected, undo } = await seatOf(slots);
      try {
        injected.load();
        await until(() => injected.directory.getSnapshot().status === "ready");
        const result = await injected.select({
          provider: "a",
          model: "m2",
          reasoningEffort: "high",
        });
        expect(result.ok, "带强度的选中也必须被宿主接受").toBe(true);
        const select = calls.filter((call) => call.endpoint === "session/selectModel");
        expect(select, "强度走同一条 wire").toHaveLength(1);
        const request = recordFieldOf(recordFieldOf(select[0]?.payload, "args"), "request");
        // 强度**必须**出现在载荷里：选择器里选了强度、宿主却收不到，就是"界面上变了、实际没变"。
        expect(request).toMatchObject({
          sessionId: "s1",
          provider: "a",
          model: "m2",
          reasoningEffort: "high",
        });
      } finally {
        undo();
      }
    } finally {
      await dispose();
    }
  });
});
