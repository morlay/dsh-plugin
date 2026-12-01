// 断线重连之后，**座位要跟着新代刷新**（从 `ClientConnection` 这条缝验，用真 socket）。
//
// 这一条钉的是今天我们挖出来的那条死结：
//
//   socket 断 → 在途流全收场 → （我们以前）没有新代 → 消费方不重开流 → 永远没有新 socket
//
// 判据是**结论级 + 对照组**：
// 1. 断开前选 `a/m2` → 座位显示 `a/m2`；
// 2. 断开（socket 真的关掉）→ 新代被铸（`generation.id` 增大 + `connection/reset` 发出）；
// 3. 重开的两条 `session/control` 流里再选 `a/m3` → 座位显示 `a/m3`；
// 4. 断开期间宿主改过的目录项（标题）在重连后跟上来（`handleConnected()` 的 `refreshList`）。
//
// 换掉的东西只有**服务器实现的应答内容**：socket / 传输 / 连接服务 / 会话行 / 上游那一行全是真实现。
import {
  bootstrapApplication,
  configure,
  EventEmitter,
  inject,
  Injectable,
  without,
} from "@morlay/zephyr";
import {
  ClientConnection,
  ClientConnectionDefault,
  ConfigFormsInMemory,
  provideClientChain,
  provideClientConnection,
  provideTheme,
  RemoteDefault,
  Slots,
  muxTransport,
} from "@morlay/zephyr-app/client";
import { CommandUi } from "@morlay/dsh-command/ui";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { SessionController } from "../../contract/index.ts";
import { provideSessionsStore } from "../sessions.provide.ts";
import { describe, expect, test } from "@morlay/dsh-conversation/testing";
import { onTestFinished } from "vitest";
import { ModelSelectionSlots } from "../model-selection-slots.ts";
import { SubagentsEndpointClient } from "@morlay/dsh-agent/ui";
import { closeMux, serveMux } from "./support/mux-serve.ts";
import { request as httpRequest } from "node:http";

/**
 * unary 的 HTTP 载体：**直接用 `node:http`**。
 *
 * happy-dom 会把 `globalThis.fetch` 换成它自己的实现，跨源 POST 回来的是 503——用它验的就不是我们的
 * wire 了（第一版就是这么红的：`transport failure for /api/session/list: HTTP 503`）。
 * @param target - 绝对地址。
 * @param init - `fetch` 那套 init（只用到 body / method）。
 * @returns 形状与 `Response` 够用的那几项。
 */
async function httpPost(target: string, init: RequestInit): Promise<Response> {
  const url = new URL(target);
  const body = typeof init.body === "string" ? init.body : "";
  const { status, text } = await new Promise<{ status: number; text: string }>(
    (resolve, reject) => {
      const call = httpRequest(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname,
          method: init.method ?? "POST",
          headers: {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
          response.on("end", () => {
            resolve({
              status: response.statusCode ?? 0,
              text: Buffer.concat(chunks).toString("utf8"),
            });
          });
        },
      );
      call.on("error", reject);
      call.end(body);
    },
  );
  return {
    ok: status === 200,
    status,
    json: async () => JSON.parse(text) as unknown,
  } as unknown as Response;
}

/** 宿主目录（两个 provider 分组，`a/m1` 是当前选择）。 */
const CATALOG = {
  default: { provider: "a", model: "m1" },
  routableProviders: ["a"],
  groups: [
    {
      id: "a",
      name: "Provider A",
      models: [
        { id: "m1", name: "M1" },
        { id: "m2", name: "M2" },
        { id: "m3", name: "M3" },
      ],
    },
  ],
  failures: [],
};

/** 等条件成立。 */
async function until(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  for (let waited = 0; !check() && waited < timeoutMs; waited += 10) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** 座位的业务面（`ModelSelectInjected`）。 */
interface SeatInjected {
  readonly available: boolean;
  readonly directory: {
    getSnapshot(): {
      readonly status: string;
      readonly current?: { readonly provider: string; readonly model: string } | null;
    };
  };
  readonly load: () => void;
  readonly select: (selection: { provider: string; model: string }) => Promise<{ ok: boolean }>;
}

/**
 * `connection/reset` 的订阅桥。
 *
 * 事件名是 cordis 的字符串事件，测试这份 program 里没有那层类型增强；`ctx.on("connection/reset")` 会
 * 报 `keyof Events` 不含它。用本仓的事件桥（`EventEmitter`）订阅：一处收口、不靠断言。
 */
@Injectable()
class ConnectionReset extends EventEmitter<[], void> {
  constructor() {
    super("connection/reset");
  }
}

/**
 * 把传输换成本仓的生产实现（`muxTransport` + 真 socket 工厂）：装配期就装，早于第一条 `session/control`。
 */
@Injectable()
class SocketTransport {
  /** 换装点是 `RemoteDefault` 自己的方法（契约不列它）：按实现类注入，不靠断言。 */
  private readonly remote = inject(RemoteDefault);

  private readonly connection = inject(ClientConnection);

  private readonly options: { readonly origin: string };

  constructor(options: { readonly origin: string }) {
    this.options = options;
  }

  onInit(): void {
    const origin = this.options.origin;
    this.remote.useTransport(
      muxTransport(
        () => this.connection,
        (input, init) => httpPost(`${origin}${new URL(String(input), origin).pathname}`, init),
      ),
    );
  }
}

describe("断线重连后的模型选择（真 socket）", { timeout: 30_000 }, () => {
  test("断开前后各选一次：座位都显示新的选中，目录项也跟上", async () => {
    const { url, handlers, server } = await serveMux();
    onTestFinished(() => closeMux(server));

    // ---- 服务器侧：目录 + 模型目录 + 选中 + control 流（内容由用例推进） ----
    let title = "会话一";
    let selection = { provider: "a", model: "m1" };
    let controlOpens = 0;
    let seq = 1;
    const queue: unknown[] = [];
    let wake: (() => void) | undefined;
    const baseline = () => ({
      type: "baseline",
      value: {
        projections: {
          s1: { asOfSeq: -1, values: { modelSelection: { lastUsed: null, next: selection } } },
        },
      },
    });
    handlers.register("session/list", async () => ({
      items: [
        {
          sessionId: "s1",
          id: "s1",
          title,
          displayTitle: title,
          cwd: "/tmp",
          running: false,
          retainedBy: {},
          blank: false,
          updatedAt: 0,
          projections: { kind: "sequenced", asOfSeq: 0, values: { title } },
        },
      ],
    }));
    handlers.register("session/modelCatalog", async () => CATALOG);
    handlers.register("session/selectModel", async (args: Record<string, unknown>) => {
      const request = args.request as { provider: string; model: string };
      selection = { provider: request.provider, model: request.model };
      // 真宿主在 `onEventChanged` 里广播这一帧（宿主侧实测形状）。
      seq += 1;
      queue.push({
        type: "projection",
        sessionId: "s1",
        seq,
        changes: [{ key: "modelSelection", val: { lastUsed: null, next: selection } }],
      });
      wake?.();
      return { selected: selection };
    });
    handlers.registerStream("session/control", () => {
      controlOpens += 1;
      return {
        async *[Symbol.asyncIterator](): AsyncGenerator<unknown> {
          yield baseline();
          for (;;) {
            const next = queue.shift();
            if (next !== undefined) {
              yield next;
              continue;
            }
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
            wake = undefined;
          }
        },
      };
    });

    const httpOrigin = url.replace(/^ws/u, "http");
    const app = await bootstrapApplication({
      providers: [
        // 真 client 链：只把连接面换成**配了 origin 的真实现**（接缝外侧：socket 代由真 socket 推进）。
        ...provideClientChain(without(ClientConnectionDefault)),
        ConfigFormsInMemory,
        ...provideTheme(),
        ...provideClientConnection(configure(ClientConnectionDefault, { origin: httpOrigin })),
        { provide: SocketTransport, config: { origin: httpOrigin } },
        ConnectionReset,
        ...provideSessionsStore(),
        {
          provide: CommandUi,
          useFactory: () => ({
            register: () => () => {},
            decorate: () => () => {},
            dismiss: () => {},
          }),
        },
        // 座位的目录服务 inject `remote.subagents`（alpha.3 起子代理也能换模型）：这个名字要靠
        // `SubagentsEndpointClient` 挂上组（真装配里在 `conversation-ui.provide.ts`）。
        SubagentsEndpointClient,
        ModelSelectionSlots,
      ],
      timeoutMs: 20_000,
    });
    onTestFinished(() => app.dispose().catch(() => {}));

    let resets = 0;
    app.get(ConnectionReset).on(() => {
      resets += 1;
    });

    const connection = app.get(ClientConnection);
    const sessions = app.get(SessionController);
    // 等**第一代**建起来：首条 socket 的 `open` 会铸代并广播 reset，
    // 而 reset 里的 `handleConnected()` 自己会重拉一次目录（上游顺序），所以这里等的是它的结果。
    await until(() => connection.generation.getSnapshot().id >= 1);
    await sessions.refresh();
    await until(() => sessions.list.getSnapshot().ids.includes(SessionId("s1")));
    sessions.retain(SessionId("s1"), { source: "gateway" });

    const slots = app.get(Slots);
    // 上游没有 `registerDynamic`：`register` 就是「key 只有运行时才知道」的入口，`as never` 收窄。
    const undo = slots.register(
      {
        name: "root",
        children: { "conversation.input.model": { kind: "single", scope: "session" } },
      } as never,
      (() => null) as never,
    );
    try {
      await until(() => slots.entries("conversation.input.model" as never).length > 0);
      const entry = slots.entries("conversation.input.model" as never)[0] as
        | { inject?: (sessionId: unknown) => SeatInjected }
        | undefined;
      const injected = entry?.inject?.("s1" as never);
      if (injected === undefined) throw new Error("座位没注册出 inject 工厂");
      injected.load();
      await until(() => injected.directory.getSnapshot().status === "ready");
      expect(injected.directory.getSnapshot().current, "第一代的基线选择").toMatchObject({
        provider: "a",
        model: "m1",
      });
      await until(() => controlOpens > 0);

      // ---- 对照组 A：断开之前选 a/m2 → 座位显示 a/m2 ----
      expect((await injected.select({ provider: "a", model: "m2" })).ok).toBe(true);
      await until(() => injected.directory.getSnapshot().current?.model === "m2");
      expect(injected.directory.getSnapshot().current, "选 A 就要显示 A").toMatchObject({
        provider: "a",
        model: "m2",
      });

      // ---- 断开：宿主换了一代（socket 真关、内容也变了） ----
      const opensBefore = controlOpens;
      const idBefore = connection.generation.getSnapshot().id;
      title = "会话一（宿主重启后改名）";
      connection.reconnect();
      await until(() => connection.generation.getSnapshot().id > idBefore, 5_000);
      expect(
        connection.generation.getSnapshot().id,
        "socket 重新建起来之后必须铸新的一代（否则下游全部不重开）",
      ).toBeGreaterThan(idBefore);
      expect(resets, "换代必须广播 connection/reset（上游 15+ 行的复位点）").toBeGreaterThan(0);
      await until(() => controlOpens > opensBefore, 5_000);
      expect(controlOpens, "换代后两条 session/control 流都要重开").toBeGreaterThan(opensBefore);

      // ---- 对照组 B：新的一代里选 a/m3 → 座位显示 a/m3 ----
      await until(() => injected.directory.getSnapshot().status === "ready");
      expect((await injected.select({ provider: "a", model: "m3" })).ok).toBe(true);
      await until(() => injected.directory.getSnapshot().current?.model === "m3");
      expect(injected.directory.getSnapshot().current, "断开之后选 B 也要显示 B").toMatchObject({
        provider: "a",
        model: "m3",
      });

      // ---- 目录项跟上：`handleConnected()` 的 `refreshList` ----
      await until(() => sessions.list.getSnapshot().byId[SessionId("s1")]?.title === title);
      expect(
        sessions.list.getSnapshot().byId[SessionId("s1")]?.title,
        "重连之后宿主改过的目录项要跟上来（少了 handleConnected 就冻在旧代）",
      ).toBe(title);
    } finally {
      undo();
    }
  });
});
