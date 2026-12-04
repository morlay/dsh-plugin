// `sessions` 行的**浏览器侧闭环**：目录快照 + `binding()` 的形状。
//
// 咬住的判据是「权限 chip 能不能发」那条链：上游 `ui-permission-presets` 的 chip 走
//
//   sessions.binding(sessionId)?.session.command('/permission <preset>')
//
// 缺 `binding` 或 `session.command` 时它会抛错，而它的调用方 `.catch(() => false)` 把错误吞掉——
// 表现是「点了确认什么都不发」。所以这里直接断言 `binding().session.command()` 会落到 `CommandRunner`。
//
// 不需要浏览器：`RemoteDefault` 与 `SessionEndpointClient` 都是真实现，只把**传输**换成 mock 宿主
// （本 spec 的被测面是 `SessionControllerDefault` 自己的目录/binding 逻辑）；`CommandRunner` 是兄弟域端口，
// 用记录型替身。
import { CommandId } from "@deepseek-ai/dsh-commands/src/brand.ts";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { CommandRunner } from "@morlay/dsh-command/contract";
import type { CommandExecuteValue } from "@morlay/dsh-command/endpoint";
import { bootstrapApplication, Injectable, type App } from "@morlay/zephyr";
import { provideClientRemote } from "@morlay/zephyr-app/client";
import { describe, expect, test } from "@morlay/dsh-conversation/testing";
import { onTestFinished } from "vitest";
import { arrayFieldOf, isRecord, recordFieldOf, stringFieldOf } from "../../__tests__/support/wire.ts";
import { methodOf } from "./support/private-face.ts";
import { SessionController } from "@morlay/dsh-conversation/contract";
import { Projections } from "../projections/projections.service.ts";
import { provideSessionsStore } from "../sessions.provide.ts";
import { MockHost, MockHostTransport } from "@morlay/zephyr-app/testing";
import { ClientConnection } from "@morlay/zephyr-app/client";

/**
 * 一条目录行，**按上游 `session/list` 的真实形状**（`{ items: [...] }`，每项带 `id` / `displayTitle` /
 * `running` / `retainedBy` / `blank` / `updatedAt`）。
 *
 * 替身必须用上游形状：用我们自己编的 `{ ids, byId }` 就等于"测的是替身与 UI 的自洽"，
 * 宿主换成真实现时才会发现 UI 只认旧形状——那就是 `session/list 的响应形状不符合契约` 的来源。
 */
const ROWS = {
  items: [
    {
      sessionId: "s1",
      id: "s1",
      title: "first",
      displayTitle: "first",
      cwd: "/tmp",
      running: false,
      retainedBy: {},
      blank: false,
      updatedAt: 0,
    },
    {
      sessionId: "s2",
      id: "s2",
      title: "second",
      displayTitle: "second",
      cwd: "/tmp",
      running: true,
      retainedBy: {},
      blank: false,
      updatedAt: 0,
    },
  ],
};

/** 宿主 `session/control` 的一个订阅者（真宿主 `SessionControlController.streams` 同形）。 */
interface ControlSubscriber {
  readonly pending: unknown[];
  wake?: (() => void) | undefined;
}

/**
 * 宿主的 `session/control`（真宿主 `SessionControlController` 那一端）：一条基线 + 按需推帧。
 *
 * 帧形照上游 `SessionControlFrame`（`vendor/.../session-controller/src/types.ts`）：
 *   `{ type: 'baseline', value: { projections } }`
 *   `{ type: 'projection', sessionId, seq, changes: [{ key, val }] }`
 * —— 以前这里写的是 `type: "delta"`，宿主**从不发**这个类型；上游 `handleControlFrame` 不判 `type`
 * （只读 `sessionId`/`seq`/`changes`），所以错误帧形一直没炸，而我们的中继（判了 `type`）一条都收不到。
 *
 * **广播**语义与真宿主一致：每个订阅者一条自己的队列（本行与 `Projections` 中继各开一条流，两边都要收到）。
 */
class ControlHost {
  private readonly subscribers = new Set<ControlSubscriber>();

  /** 流式端点（`MockStreams` 的 handler：第一参是 wire 载荷）。 */
  readonly handler = (_payload: unknown, signal: AbortSignal): AsyncIterable<unknown> =>
    this.frames(signal);

  /**
   * @param signal - 订阅方的中断信号。
   * @returns 帧流。
   */
  private async *frames(signal: AbortSignal): AsyncIterable<unknown> {
    const subscriber: ControlSubscriber = { pending: [] };
    this.subscribers.add(subscriber);
    yield {
      type: "baseline",
      value: {
        projections: {
          s1: { asOfSeq: -1, values: { permissions: { currentValue: "workspace-write" } } },
        },
      },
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

  /** 当前打开的订阅数（等两条流都就位再推帧，否则中继会漏掉那一帧）。 */
  get subscriberCount(): number {
    return this.subscribers.size;
  }

  /**
   * 推一帧给所有在途流（宿主广播）。
   * @param frame - 一帧 `SessionControlFrame`。
   */
  pushFrame(frame: unknown): void {
    for (const subscriber of this.subscribers) {
      subscriber.pending.push(frame);
      subscriber.wake?.();
    }
  }
}

/** 等条件成立（流打开、帧落地都是异步的，不靠固定时长猜）。
 * @param check - 条件。
 * @param timeoutMs - 上限。
 */
async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  for (let waited = 0; !check() && waited < timeoutMs; waited += 10) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (!check()) throw new Error(`until：条件在 ${String(timeoutMs)}ms 内没有成立`);
}

/**
 * `session/follow` 的帧序列（宿主侧的真实形状）：首帧给空窗口，随后一条事件 + 一帧投影增量。
 * @param signal - 订阅方的中断信号。
 * @returns 帧流。
 */
async function* followFrames(signal: AbortSignal): AsyncGenerator {
  yield {
    type: "snapshot",
    // 空窗口的游标是 `-1`（上游 `SessionEventStream` 的 `emptyCursor`）。
    cursor: -1,
    records: [],
    hasMore: false,
    projections: { asOfSeq: 0, values: { permissions: { currentValue: "workspace-write" } } },
    // 事件流 opt-in 了 assistant 基线：首帧不带它，上游判成协议错误并放弃整个窗口。
    assistantStream: { revision: 0 },
  };
  if (signal.aborted) return;
  yield { type: "event", event: { type: "turn/start", seq: 0, time: 1, data: { turn: 1 } } };
  // 投影增量**不从这里来**：上游 `SessionFollowFrame` 只有 snapshot / event / assistant-stream，
  // 活的投影变更走 `session/control`（见下面的 `ControlHost`）。
  await new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/** 命令面的替身：记录 chip 提交的那一行，并按 `outcome` 给出注册表的结算值。 */
@Injectable()
class RecordingCommandRunner extends CommandRunner {
  readonly calls: { sessionId: string; name: string; input?: string }[] = [];

  /** 下一次执行要回的结算值（默认成功）。 */
  outcome: CommandExecuteValue["result"] = { kind: "success" };

  async run(sessionId: SessionId, name: string, input?: string): Promise<CommandExecuteValue> {
    this.calls.push({ sessionId, name, ...(input === undefined ? {} : { input }) });
    return { commandId: CommandId(`command-${this.calls.length}`), result: this.outcome };
  }
}

/**
 * 连接面替身：`Projections` 读 `connection.generation` 跟连接代换代。
 * 本 spec 只有一个稳定代，换代回调永不触发。
 */
@Injectable()
class FakeConnection extends ClientConnection {
  readonly interactions = "none" as const;

  readonly generation = {
    getSnapshot: () => ({ id: 1, host: { home: "" } }),
    subscribe: () => () => {},
  };

  readonly isLoopback = true;

  readonly state = { getSnapshot: () => "connected" as const, subscribe: () => () => {} };

  readonly openWebSocket = (): WebSocket => {
    throw new Error("本 spec 不走 wire");
  };

  readonly registerGenerationSource = () => () => {};

  readonly rpc = { call: async () => ({ ok: true as const, value: undefined }) };

  reconnect(): void {}

  readonly start = () => ({ stop: () => {} });
}

/**
 * 装数据面：只需要 `sessions` 服务本身（渲染栈不在被测面内）。
 * @returns app 与命令执行器的替身。
 */
async function boot(): Promise<{
  app: App;
  runner: RecordingCommandRunner;
  control: ControlHost;
}> {
  const control = new ControlHost();
  const host = new MockHost(
    {
      // 目录行（`session/list` 的应答形状就是上游 `{ items }`）。
      "session/list": () => ROWS,
      "session/create": () => ({ sessionId: "s3" }),
      // 与宿主侧 `session/page` 的真实应答同形（`records` / `hasMore`）。
      "session/page": () => ({ records: [], hasMore: false }),
    },
    {
      // 流式两条：`follow` 喂事件窗口，`control` 喂投影读面。
      "session/follow": (_payload, signal) => followFrames(signal),
      "session/control": control.handler,
    },
  );
  // 执行器替身也留一个句柄：断言读的是它自己的记录，不必从 `app.get` 上再收窄一次类型。
  const runner = new RecordingCommandRunner();
  const app = await bootstrapApplication({
    providers: [
      { provide: CommandRunner, useValue: runner },
      { provide: ClientConnection, useFactory: () => new FakeConnection() },
      // 真 `Remote` + 真 `SessionEndpointClient`（本 spec 只换传输）：分派、`whenNamespace`、
      // `faceOf` 包装、`remote.session` 的发布都照真跑。
      ...provideClientRemote(),
      { provide: MockHost, useValue: host },
      MockHostTransport,
      // 投影读面随 `provideSessionsStore()` 一起装（它内含 `provideProjections()`）：这里不再重复列。
      ...provideSessionsStore(),
    ],
    timeoutMs: 20_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return { app, runner, control };
}

/**
 * 一帧投影更新（上游 `SessionControlFrame` 的 `projection` 形态：`changes` 里逐键给新值）。
 * @param seq - 引起这次变更的已提交事件 seq。
 * @param preset - 新的权限档位。
 * @param type - 帧标签；**判据不依赖它**（下游按字段判，见第 ③ 条）。
 * @returns 一帧控制流。
 */
function permissionFrame(seq: number, preset: string, type = "projection"): unknown {
  return {
    type,
    sessionId: "s1",
    seq,
    changes: [{ key: "permissions", val: { currentValue: preset } }],
  };
}

/**
 * 座位那条路的读面：`binding().session.projections.faceOf`（上游会话行喂的）。
 * @param sessions - 会话契约。
 * @returns 读面；binding 不存在时 `undefined`。
 */
function seatFaceOf(sessions: SessionController) {
  const binding = sessions.binding("s1");
  // `SessionBinding` 是上游的类型：`session` 那一面按字段判过再取（缺它就是还没物化）。
  const session = recordFieldOf(binding, "session");
  const projections = recordFieldOf(session, "projections");
  if (projections === undefined) throw new Error("binding 没有 projections 面");
  const faceOf = methodOf(projections, "faceOf", "binding().session.projections");
  const face = reflectFaceOf(faceOf, projections, "permissions");
  return face;
}

/**
 * 调一次 `faceOf(key)` 并判返回值答得出 `getSnapshot`。
 * @param faceOf - `faceOf` 方法（已判过可调用）。
 * @param owner - 方法要的 `this`。
 * @param key - 投影键。
 * @returns 读面。
 */
function reflectFaceOf(
  faceOf: (...args: unknown[]) => unknown,
  owner: object,
  key: string,
): { getSnapshot(): unknown } {
  const face: unknown = Reflect.apply(faceOf, owner, [key]);
  if (!isProjectionFace(face)) throw new Error(`faceOf("${key}") 没给读面：投影面变了？`);
  return face;
}

/**
 * 判一个值是不是投影读面（`getSnapshot` 在）。
 * @param value - `faceOf(...)` 的返回值。
 * @returns 是不是读面。
 */
function isProjectionFace(value: unknown): value is { getSnapshot(): unknown } {
  return isRecord(value) && typeof Reflect.get(value, "getSnapshot") === "function";
}

/**
 * 座位那条路的当前档位。
 * @param sessions - 会话契约。
 * @returns 档位；还没值就是 `undefined`。
 */
function seatValueOf(sessions: SessionController): string | undefined {
  return stringFieldOf(seatFaceOf(sessions).getSnapshot(), "currentValue");
}

/**
 * `Projections` 中继那条路的当前档位（`useProjection` 那类界面读的就是它）。
 * @param projections - 投影中继。
 * @returns 档位；还没值就是 `undefined`。
 */
function relayValueOf(projections: Projections): string | undefined {
  const snapshot: unknown = projections.faceOf("s1", "permissions").getSnapshot();
  return stringFieldOf(snapshot, "currentValue");
}

describe("sessions 行的目录与 binding", () => {
  test(
    "`refresh()` 后目录有行，`binding(id).session.command` 能提交一行命令",
    { timeout: 20_000 },
    async () => {
      const { app, runner } = await boot();
      const service = app.get(SessionController);

      expect(service.list.getSnapshot().ids).toEqual(["s1", "s2"]);
      // 上游 `binding` 读已物化的 scope（`scopes.get(id)?.binding`）：先 retain 才会有。
      service.retain(SessionId("s1"), { source: "gateway" });
      // 契约面把 `binding` 标成 `unknown`（本装配不承诺上游 `SessionBinding` 的完整面）：
      // 这里按上游真形状收窄一次，断言读的就是 `binding().session.command`。
      const binding = service.binding("s1") as
        | { session?: { command(line: string): Promise<unknown> } }
        | undefined;
      expect(binding, "有目录行就必须有 binding（否则权限 chip 早退）").toBeDefined();
      expect(typeof binding?.session?.command, "`session.command` 必须是函数").toBe("function");

      const result = await binding?.session?.command("/permission danger-full-access");
      expect(result).toEqual({ ok: true, value: { matched: true } });
      // 命令被拆成 name + input 交给执行器（上游 chip 传的是整行 `/permission <preset>`）。
      expect(runner.calls).toEqual([
        { sessionId: "s1", name: "permission", input: "danger-full-access" },
      ]);
    },
  );

  test(
    "命令结算为 error 时 `command()` 不能报成功（否则 chip 把失败当成了「切换好了」）",
    { timeout: 20_000 },
    async () => {
      const { app, runner } = await boot();
      const service = app.get(SessionController);
      service.retain(SessionId("s1"), { source: "gateway" });
      // 注册表认得这条命令（`matched` 为真）但处理器结算成失败——例如 preset 名不在目录里。
      runner.outcome = { kind: "error", text: 'unknown preset "read-only"' };

      const binding = service.binding("s1") as
        | {
            session?: {
              command(
                line: string,
              ): Promise<
                | { ok: true; value: { matched: boolean } }
                | { ok: false; error: { code: string; message: string } }
              >;
            };
          }
        | undefined;
      const result = await binding?.session?.command("/permission read-only");
      expect(result?.ok, "处理器报错必须让调用方看得见").toBe(false);
      expect(result?.ok === false ? result.error.message : "").toContain("unknown preset");
    },
  );

  test(
    "`session/follow` 推来的事件帧会进事件窗口（投影/内容因此能更新）",
    { timeout: 20_000 },
    async () => {
      const { app } = await boot();
      const service = app.get(SessionController);
      // 目录行存在 → 建 binding 时就会开 follow（`startFollow`）。
      service.retain(SessionId("s1"), { source: "gateway" });
      const binding = service.binding("s1");
      const eventSource = recordFieldOf(binding, "eventSource");
      expect(eventSource, "binding 必须带事件源").toBeDefined();
      // 让 fake 的 follow 推一帧 `{ type:'event', event }`（与宿主侧发的形状一致）。
      await new Promise((resolve) => setTimeout(resolve, 20));
      const getSnapshot = methodOf(eventSource ?? {}, "getSnapshot", "binding().eventSource");
      const snapshot: unknown = Reflect.apply(getSnapshot, eventSource ?? {}, []);
      const entries = arrayFieldOf(snapshot, "entries") ?? [];
      // 窗口里的 `entries` 就是 `SessionEventLikeEntry`（`{ type: 'event', event }`）：
      // 判据是"宿主推的那条事件到了窗口"——投影与对话内容都从这里派生。
      expect(
        entries.map((entry) => stringFieldOf(entry, "type")),
        "事件帧必须是 `event` 包装",
      ).toContain("event");
      const pushed = entries.find((entry) => stringFieldOf(entry, "type") === "event");
      expect(stringFieldOf(recordFieldOf(pushed, "event"), "type"), "包装里是宿主推的那条事件").toBe(
        "turn/start",
      );
    },
  );

  test("投影增量帧会更新 `faceOf`（chip 文案因此跟着变）", { timeout: 20_000 }, async () => {
    const { app, control } = await boot();
    const service = app.get(SessionController);
    service.retain(SessionId("s1"), { source: "gateway" });
    const face = seatFaceOf(service);
    expect(face, "binding 必须提供投影读面").toBeDefined();
    await until(() => control.subscriberCount > 0);
    control.pushFrame(permissionFrame(1, "danger-full-access"));
    await until(() => seatValueOf(service) === "danger-full-access");
    expect(seatValueOf(service), "投影增量必须写进 faceOf").toBe("danger-full-access");
  });

  // 「同一帧喂两个消费方」——这条判据以前不存在，所以中继的帧形错了很久都没红：
  // 座位那条路（上游 `SessionManager.handleControlFrame`，不判 `type`）一直是对的，
  // 而 `Projections` 中继只认旧的 `{ key, value }` 形状，真宿主的帧一条都落不进去。
  test(
    "同一帧两个消费方都要跟上：`binding().session.projections` 与 `Projections.faceOf`",
    { timeout: 20_000 },
    async () => {
      const { app, control } = await boot();
      const service = app.get(SessionController);
      const projections = app.get(Projections);
      service.retain(SessionId("s1"), { source: "gateway" });
      // 两条流都就位再推帧：`SessionControllerDefault` 与 `ProjectionsDefault` 各开一条 `session/control`。
      await until(() => control.subscriberCount >= 2);
      expect(relayValueOf(projections), "基线先到（中继的唯一初值来源）").toBe("workspace-write");

      control.pushFrame(permissionFrame(1, "danger-full-access"));

      await until(() => relayValueOf(projections) === "danger-full-access");
      expect(seatValueOf(service), "座位那条流必须跟上").toBe("danger-full-access");
      expect(
        relayValueOf(projections),
        "Projections 中继也必须跟上（它一错，读 useProjection 的界面就永远停在旧值）",
      ).toBe("danger-full-access");
    },
  );

  test(
    "`seq` 递增连推两帧：中继拿到的是最新值（不吞帧、不回退）",
    { timeout: 20_000 },
    async () => {
      const { app, control } = await boot();
      const service = app.get(SessionController);
      const projections = app.get(Projections);
      service.retain(SessionId("s1"), { source: "gateway" });
      await until(() => control.subscriberCount >= 2);

      control.pushFrame(permissionFrame(2, "read-only"));
      await until(() => relayValueOf(projections) === "read-only");
      control.pushFrame(permissionFrame(3, "danger-full-access"));

      await until(() => relayValueOf(projections) === "danger-full-access");
      expect(relayValueOf(projections), "后一帧必须落地（吞帧会表现为「有时对有时不对」）").toBe(
        "danger-full-access",
      );
      expect(seatValueOf(service), "两个消费方读的是同一个逻辑值").toBe("danger-full-access");
    },
  );

  // ③ 验的是「**不按 `type` 判**」：上游换个标签 / 加个别名，只要形状里带 `changes`，中继就得处理。
  // 我们曾经按 `type` 判（`type !== "projection"` 就丢），于是与上游的宽容度不同：
  // 上游 `SessionManager.handleControlFrame` 根本不看 `type`，它读的是 `changes`。
  test(
    "带 `changes` 的未知 `type` 也照常处理（宽容度与上游一致，不静默丢帧）",
    { timeout: 20_000 },
    async () => {
      const { app, control } = await boot();
      const service = app.get(SessionController);
      const projections = app.get(Projections);
      service.retain(SessionId("s1"), { source: "gateway" });
      await until(() => control.subscriberCount >= 2);

      // 上游若把标签换名（`projection-delta` 之类），形状不变：中继必须照常落库。
      control.pushFrame(permissionFrame(1, "danger-full-access", "projection-delta"));

      await until(() => relayValueOf(projections) === "danger-full-access");
      expect(
        relayValueOf(projections),
        "按 `type` 判会把这类帧静默丢掉（真机症状：界面停在旧值，只在换版本后出现）",
      ).toBe("danger-full-access");
      expect(seatValueOf(service), "两个消费方仍然一致").toBe("danger-full-access");
    },
  );

  test("目录里没有的 id 不给 binding（主区因此能停在 hero）", { timeout: 20_000 }, async () => {
    const { app } = await boot();
    const service = app.get(SessionController);
    expect(service.binding("nope")).toBeUndefined();
  });
});
