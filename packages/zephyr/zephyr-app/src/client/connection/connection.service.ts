// connection 的 client 半：**自己实现**（不走上游 `apply`，也不依赖它的 `installConnection`）。
//
// 契约成员见 `connection/client.contract.ts`（逐条取上游 `ConnectionHandle` 的类型）。
// 上游实现把它们和认证、全局 transport 钩子缠在一起，且实测 `ctx.provide` 没进我们的作用域——
// 与其猜，不如按契约自己实现：socket 自己建，**rpc 面直接用上游的 `createWebConnectionRpc`**
// （相关号、信封校验与失败口径都是上游的，我们只把 `fetch` 接到本进程的 origin 上）。
import { createWebConnectionRpc } from "@deepseek-ai/dsh-client-connection/src/client/rpc.ts";
import { Injectable, type Context, type OnInit } from "@morlay/zephyr";
import { ClientConnection, type ConnectionGeneration } from "@morlay/zephyr-app/contract";

/** 装配选项：`origin` 是「这个进程对外的地址」，浏览器里默认取 `location`。 */
export interface ClientConnectionOptions {
  /** 形如 `http://127.0.0.1:3080`；非浏览器宿主必须显式给。 */
  readonly origin?: string;
}

@Injectable()
export class ClientConnectionDefault extends ClientConnection implements OnInit {
  readonly interactions = "answer" as const;

  private readonly options: ClientConnectionOptions;

  constructor(options: ClientConnectionOptions = {}) {
    super();
    this.options = options;
    // 初始世代：`id: 0` = 「还没建起过任何一代」。宿主信息随快照给，消费方无条件读它。
    this.generationSnapshot = { id: 0, host: { home: this.origin } };
  }

  /** 这个进程的 origin：显式配置优先，其次才是浏览器事实。 */
  private get origin(): string {
    if (this.options.origin !== undefined) return this.options.origin;
    return typeof location === "undefined" ? "" : location.origin;
  }

  /**
   * 连接世代：**每次真正建起一条 socket 就铸新一代**（`open` 事件里铸，不在这里读）。
   *
   * 快照对象在两次换代之间**身份稳定**（`useSyncExternalStore` 的依赖比得下去重）；换代时换新对象并通知。
   * 上游 `ClientRemoteService.$host` 无条件 `generation.getSnapshot()`：给它 `undefined` 会在渲染期直接炸。
   */
  readonly generation = {
    getSnapshot: (): ConnectionGeneration => this.generationSnapshot,
    subscribe: (listener: () => void): (() => void) => {
      this.generationListeners.add(listener);
      return () => {
        this.generationListeners.delete(listener);
      };
    },
  };

  /** 当前世代快照（换代换对象，不原地改）。 */
  private generationSnapshot: ConnectionGeneration;

  private generationId = 0;

  private readonly generationListeners = new Set<() => void>();

  /**
   * 已经铸过代的那条 socket。
   *
   * 按**句柄**认，不用布尔量：同一条 socket 上 `open` 只该算一次（浏览器不会重复触发，但补发/测试替身会），
   * 而换一条 socket 就必须重新铸——那正是「换代」的定义。
   */
  private readonly mintedSockets = new WeakSet<WebSocket>();

  readonly isLoopback = true;

  readonly openWebSocket = (path: string): WebSocket => {
    const origin = this.origin;
    this.lastSocketPath = path;
    this.setState("connecting");
    const socket = new WebSocket(`${origin.replace(/^http/, "ws")}${path}`);
    this.lastSocket = socket;
    socket.addEventListener("open", () => {
      if (this.lastSocket !== socket) return;
      this.setState("connected");
      // 换代只在这里发生：socket **真的建起来了**才算新的一代（断开本身不算——断线风暴会把它变成一串空转）。
      this.mintSocketGeneration(socket);
    });
    // 断开与失败都算"没连上"：宿主关了之后侧栏不该还显示「已连接」。
    socket.addEventListener("close", () => {
      if (this.lastSocket === socket) this.setState("disconnected");
    });
    socket.addEventListener("error", () => {
      if (this.lastSocket === socket) this.setState("disconnected");
    });
    return socket;
  };

  /**
   * 逻辑 RPC 通道：**上游的实现**（`createWebConnectionRpc`），只换掉 `fetch` 的地址。
   *
   * 上游那张面只有 `call`（必需）与 `open`（流载体，浏览器传输省略）；`open` 不提供正是它的口径。
   */
  readonly rpc = createWebConnectionRpc((input, init) =>
    fetch(`${this.origin}/${String(input).replace(/^\//u, "")}`, init),
  );

  /** 当前连接状态：由**真实 socket 生命周期**驱动（open / close / error）。 */
  private snapshot: "connected" | "connecting" | "disconnected" = "connecting";

  private readonly listeners = new Set<() => void>();

  /** 最后一次建连的路径：`reconnect()` 用它重开一条。 */
  private lastSocketPath: string | undefined;

  /**
   * 连接恢复状态（上游设置页与侧栏的「重连」入口读它）。
   *
   * 值域与上游同形，来源是真实的 mux socket：`open` → `connected`，`close` / `error` → `disconnected`。
   * 之前这里恒 `connected`，所以宿主断了前端没有任何反应。
   */
  readonly state = {
    getSnapshot: (): "connected" | "connecting" | "disconnected" => this.snapshot,
    subscribe: (listener: () => void): (() => void) => {
      this.listeners.add(listener);
      return () => {
        this.listeners.delete(listener);
      };
    },
  };

  /**
   * 铸新一代并广播复位通知。
   *
   * 两件事必须一起做，缺一条上游就"看起来对、实际不动"：
   * 1. `generation` 换快照 + 通知——我们的行（两条 `session/control` 流）靠它重开；
   * 2. `ctx.emit('connection/reset')`——上游 15+ 条 client 行（`ui-model-selection` 的目录、
   *    `ui-commands`、`ui-skill`、设置镜像…）把**作废旧代缓存**挂在它上面，不发就全空转。
   * @param socket - 刚建起来的那条 socket。
   */
  private mintSocketGeneration(socket: WebSocket): void {
    // 同一条 socket 只铸一次；不是当前那一条（已被换掉）不铸。
    if (this.lastSocket !== socket || this.mintedSockets.has(socket)) return;
    this.mintedSockets.add(socket);
    this.mintGeneration({ home: this.origin });
  }

  /**
   * 铸一代并广播：快照换对象 + 通知 + `connection/reset`。
   * @param host - 这一代的主机信息（自己的 socket 用本进程 origin；登记来的源用它报的）。
   */
  private mintGeneration(host: ConnectionGeneration["host"]): void {
    this.generationId += 1;
    this.generationSnapshot = { id: this.generationId, host };
    for (const listener of Array.from(this.generationListeners)) listener();
    this.ctx?.emit("connection/reset");
  }

  /**
   * 登记「谁来报告换代」（上游可能调它；本形态的换代本来由自己的 socket 铸）。
   *
   * 真跑那个源：它 `ready(host)` 一次就铸一代，撤销时 abort。
   * @param source - 上游形状的换代源。
   * @returns 撤销函数。
   */
  readonly registerGenerationSource: ClientConnection["registerGenerationSource"] = (source) => {
    const abort = new AbortController();
    void source(abort.signal, (host) => {
      this.mintGeneration(host);
    }).catch(() => undefined);
    return () => {
      abort.abort();
    };
  };

  /** 本行的 ctx：`connection/reset` 从这里发；`openWebSocket` 可能早于 `onInit`（装配期建连）。 */
  private ctx: Context | undefined;

  /** 换状态并通知订阅者（同值不通知：快照身份要稳定）。 */
  private setState(next: "connected" | "connecting" | "disconnected"): void {
    if (this.snapshot === next) return;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  /**
   * 立刻重连：把当前 socket 断开，传输层（`muxTransport`）会在下一次调用 `openWebSocket` 时重开。
   * @returns 无。
   */
  readonly reconnect = (): void => {
    this.setState("connecting");
    this.lastSocket?.close();
  };

  /** 当前由本行建出的 socket（`reconnect` 要能把它掐掉）。 */
  private lastSocket: WebSocket | undefined;

  readonly start = (): { stop(): void } => ({ stop: () => {} });

  onInit(ctx: Context): void {
    this.ctx = ctx;
    // `connection` 这个名字由**装配器**按契约的 `@Injectable({ name })` 发布，这里不再手工 `provide`：
    // 同一个 ctx 里 provide 两次会直接抛 `service "connection" has been registered`（`reflect.ts:325-327`）。
  }
}
