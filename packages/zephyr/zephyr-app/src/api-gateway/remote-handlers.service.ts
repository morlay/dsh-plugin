// `RemoteHandlers` 的实现：两张表（方法路由 + 事件频道），生命周期跟着注册方走。
//
// **表自带 wire 入口**：自研 `@RemoteGroup` 组的端点只有这张表认识，上游 `/api` 通道不认它——
// 没有那段拦截器就一个都调不到（`POST /api/settings/describe` → 404）。wire 入口与表同生共死，
// 在本行 `onInit` 里挂到 `Connection` 的共享通道上；拆成两行时每个装配点都有一次忘记装桥的机会
// （dsh 形态就是这么全 404 的：三个 bundle 只装了表）。
//
// 上游一条共享通道只容一个物理拦截器，多个贡献方怎么共存归 `Connection` 行（`shareRpcChannels`）：
// 这里只管登记自己那一段认领范围。`matches` 是**运行期查表**，所以 `onInit` 时表还空着也没关系。
import type { ConnectionRpcHandlerResult, PeerScope } from "@deepseek-ai/dsh-client-connection";
import { inject, Injectable, Logger, type OnDispose, type OnInit } from "@morlay/zephyr";
import { Connection } from "../connection/contract.ts";
import { failureOf } from "../remote/remote-result.ts";
import { isObjectLike, isRecord, propertyOf } from "@morlay/zephyr-app/contract";
import {
  RemoteHandlers,
  type RemoteEventListener,
  type RemoteHandler,
  type RemoteStreamHandler,
} from "./remote-handlers.contract.ts";

/** 没有上行面时给处理器的空序列（只下行的流读了它只会结束）。 */
const EMPTY_UPLINK: AsyncIterable<unknown> = {
  // oxlint-disable-next-line require-yield -- 空流就是它的语义。
  async *[Symbol.asyncIterator](): AsyncGenerator<never> {},
};

@Injectable()
export class RemoteHandlersDefault extends RemoteHandlers implements OnInit, OnDispose {
  /**
   * wire 载体（**可选**：只装数据面的装配——纯端点测试、headless 组合——没有它，不挂即可）。
   *
   * 可选注入也参与依赖边，所以本行排在 `Connection` 之后：那时 `shareRpcChannels` 已经把共享通道装好
   * （上游一条通道只容一个物理拦截器，第二个会直接抛）。
   */
  private readonly connection = inject.optional(Connection);

  private readonly handlers = new Map<string, RemoteHandler>();

  private readonly streams = new Map<string, RemoteStreamHandler>();

  private readonly listeners = new Map<string, Set<RemoteEventListener>>();

  private readonly logger = inject(Logger);

  /** 物理拦截项的注销函数（`onDispose` 里调）。 */
  private disposeRpc: (() => Promise<void>) | undefined;

  /** 装配里没有 wire 载体这件事只报一次（每个端点各报一次就是噪声）。 */
  private warnedNoCarrier = false;

  /**
   * 把自研组的端点挂到上游共享的 `/api` 通道上。
   *
   * 只接管 **unary**：拦截器一次只回一个值，`has` 因此不放行 `registerStream` 注册过的端点
   * （流式端点在 mux 载具上）。
   * @throws `Connection` 在、但它没有 `rpc.intercept`：那是「自研端点全是 404」而装配期一切正常，必须落在这里。
   */
  onInit(): void {
    const connection = this.connection;
    if (connection === undefined) return;
    // 契约面就是这个上游实例（`Connection` 行显式 `new HostConnectionService`），它的 `rpc` 上已经装好
    // 共享通道层（见 `shareRpcChannels`）：物理拦截器一条通道只能有一个。
    const rpc = hostRpcOf(connection);
    if (rpc === undefined) {
      throw new Error(
        "remote-handlers: connection 没有 rpc.intercept，自研组的端点无处认领（线上会是全 404）",
      );
    }
    this.disposeRpc = rpc.intercept(
      "/api",
      (endpoint) => this.handlers.has(endpoint),
      async (endpoint, payload) => await this.reply(endpoint, payload),
    );
  }

  async onDispose(): Promise<void> {
    const dispose = this.disposeRpc;
    this.disposeRpc = undefined;
    await dispose?.();
  }

  register(endpoint: string, handler: RemoteHandler): () => void {
    if (this.handlers.has(endpoint)) {
      throw new Error(`[remote] ${endpoint} 已经注册过：一个 endpoint 只能有一个实现`);
    }
    // **装配期不许静默**：载体没就位时，能被认领的只剩「挂了上游 SRC 标记」的那些端点——
    // 这次的 404 就是这么查远的（那时还没有 SRC 标记，等于全 404）。注册第一个端点时点一次名。
    if (this.connection === undefined && !this.warnedNoCarrier) {
      this.warnedNoCarrier = true;
      this.logger.warn(
        "[remote] %s 没有 wire 载体（装配里没有 Connection 行）：只能靠上游 SRC 标记被认领",
        endpoint,
      );
    }
    this.handlers.set(endpoint, handler);
    return () => {
      this.handlers.delete(endpoint);
    };
  }

  registerStream(endpoint: string, handler: RemoteStreamHandler): () => void {
    if (this.streams.has(endpoint) || this.handlers.has(endpoint)) {
      throw new Error(`[remote] ${endpoint} 已经注册过：一个 endpoint 只能有一个实现`);
    }
    this.streams.set(endpoint, handler);
    return () => {
      this.streams.delete(endpoint);
    };
  }

  has(endpoint: string): boolean {
    return this.handlers.has(endpoint);
  }

  stream(
    endpoint: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    uplink: AsyncIterable<unknown> = EMPTY_UPLINK,
  ): AsyncIterable<unknown> | undefined {
    return this.streams.get(endpoint)?.(args, signal, uplink);
  }

  async invoke(
    endpoint: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const handler = this.handlers.get(endpoint);
    if (handler === undefined) {
      throw new Error(`[remote] ${endpoint} 没有实现：检查对应的服务有没有注册它`);
    }
    return handler(args, signal);
  }

  subscribe(channel: string, listener: RemoteEventListener): () => void {
    const set = this.listeners.get(channel) ?? new Set<RemoteEventListener>();
    set.add(listener);
    this.listeners.set(channel, set);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(channel);
    };
  }

  publish(channel: string, ...args: readonly unknown[]): void {
    for (const listener of Array.from(this.listeners.get(channel) ?? [])) listener(...args);
  }

  /**
   * 一条已认领的 wire 调用：`payload.args` 交给路由表，结果包成 Connection 的结果面。
   * @param endpoint - `<namespace>/<method>`。
   * @param payload - wire 载荷（`{ args: 命名参数 }`）。
   * @returns `{ ok: true, value }`，或失败面（`code` 取异常的 `HarnessError.code`）。
   */
  private async reply(endpoint: string, payload: unknown): Promise<ConnectionRpcHandlerResult> {
    try {
      return { ok: true, value: await this.invoke(endpoint, argsOf(payload)) };
    } catch (error) {
      const failure = failureOf(error);
      const details: unknown = failure.details;
      return {
        ok: false,
        error: {
          code: failure.code,
          message: failure.message,
          // Connection 的失败面要求 `details` 是对象；拿不到形状就交空对象（不塞 `undefined`）。
          details: typeof details === "object" && details !== null ? details : {},
        },
      };
    }
  }
}

/**
 * 上游共享通道的**拦截器注册面**（`HostConnectionRpc.intercept`）。
 *
 * 宿主契约 `Connection` 的 `rpc` 面就是上游 `HostConnectionRpc`（拦截器注册面），客户端那个 `call` 不进去——一边一个面，共用一个
 * 运行期对象，所以这一读法收在本文件，别处不再各写一次。
 */
interface HostRpcChannel {
  intercept(
    channel: "/api",
    matches: (endpoint: string) => boolean,
    handler: (
      endpoint: string,
      payload: unknown,
      signal: AbortSignal,
      peer: PeerScope,
    ) => Promise<ConnectionRpcHandlerResult>,
  ): () => Promise<void>;
}

/**
 * 从 `Connection` 契约实例上取宿主侧的 rpc 注册面。
 * @param connection - `Connection` 契约实例（运行期是上游 `connection` 服务）。
 * @returns 注册面；上游没有这一面时 `undefined`。
 */
function hostRpcOf(connection: object): HostRpcChannel | undefined {
  const rpc: unknown = Reflect.get(connection, "rpc");
  return isHostRpcChannel(rpc) ? rpc : undefined;
}

/**
 * 宿主侧 rpc 注册面的形状判据。
 *
 * `HostRpcChannel` 的成员全是可选方法（`intercept` / `handle`），所以「至少 `intercept` 是函数」就是它的
 * 判据——再往下写就是把它当已知形状读了。
 * @param value - 反射读到的 `connection.rpc`。
 * @returns 是不是注册面。
 */
function isHostRpcChannel(value: unknown): value is HostRpcChannel {
  return isObjectLike(value) && typeof Reflect.get(value, "intercept") === "function";
}

/**
 * wire 载荷 → 路由表的命名参数。
 *
 * 上游 unary 的载荷形如 `{ args: {…} }`（客户端 `callUnary` 与上游分派器同形）；
 * 没有这一层（或不是对象）时按空参数——与上游「载荷必须带 args」的失败口径不同：
 * 这里的失败由业务处理器自己说，不额外造一层。
 * @param payload - wire 载荷。
 * @returns 命名参数。
 */
function argsOf(payload: unknown): Readonly<Record<string, unknown>> {
  const args: unknown = propertyOf(payload, "args");
  return isRecord(args) ? args : {};
}