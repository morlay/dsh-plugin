// 测试用：把 `typertGateway` 包成 `RemoteHandlers` 的形状。
//
// 为什么需要：`session/*` 现在由**上游** `SessionController` 提供、经 `typertGateway` 分派，
// 而我们的 handler 表只剩自研端点（`workspace/*` 等）。spec 里凡是 `handlers.invoke("session/…")`
// 的地方都要走 gateway；与其每处各写一遍，不如共用这一份。
import { Connection, RemoteHandlers, TypertGateway } from "@morlay/zephyr-app";
import type { App } from "@morlay/zephyr";

/**
 * 包一层：先查本应用的 handler 表（自研端点），"没有实现"时交给 `typertGateway`（上游 `@Remote` 服务）。
 *
 * 上游方法用**抛 `RemoteError`** 表达业务失败，这里折成 wire 的错误包装，既有的
 * `errorCodeOf(...)` 断言因此继续有效。
 *
 * peer 取应用自己那颗 `Connection.browserPeer`（真实的 `PeerScope`：id / signal / principal / ctx 都由
 * 连接行给），不手拼一张面——上游分派前会读它的 `signal` 与 `principal.kind`。
 */
class GatewayHandlers extends RemoteHandlers {
  private readonly local: RemoteHandlers;

  private readonly gateway: TypertGateway;

  private readonly peer: Connection["browserPeer"];

  /**
   * @param app - 应用（取它的 handler 表、gateway 与连接面）。
   */
  constructor(app: App) {
    super();
    this.local = app.get(RemoteHandlers);
    this.gateway = app.get(TypertGateway);
    this.peer = app.get(Connection).browserPeer;
  }

  async invoke(
    endpoint: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    // 先查自研 handler 表（`workspace/*` 这类还在我们这边），"没有实现"才交给 gateway。
    try {
      return await this.local.invoke(endpoint, args, signal);
    } catch (error) {
      if (!/没有实现/.test(String(error))) throw error;
    }
    const at = endpoint.indexOf("/");
    try {
      return await this.gateway.invoke({
        namespace: endpoint.slice(0, at),
        method: endpoint.slice(at + 1),
        args,
        peer: this.peer,
      });
    } catch (error) {
      // 抛出来的是上游 `RemoteError`（带 `code` / `message`）：按字段折成 wire 的失败面。
      return {
        ok: false,
        error: {
          code: thrownFieldOf(error, "code") ?? "gateway/internal",
          message: thrownFieldOf(error, "message") ?? String(error),
        },
      };
    }
  }

  stream(
    endpoint: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    uplink?: AsyncIterable<unknown>,
  ): AsyncIterable<unknown> | undefined {
    return this.local.stream(endpoint, args, signal, uplink);
  }

  has(endpoint: string): boolean {
    return this.local.has(endpoint);
  }

  register(endpoint: string, handler: Parameters<RemoteHandlers["register"]>[1]): () => void {
    return this.local.register(endpoint, handler);
  }

  registerStream(
    endpoint: string,
    handler: Parameters<RemoteHandlers["registerStream"]>[1],
  ): () => void {
    return this.local.registerStream(endpoint, handler);
  }

  subscribe(
    channel: string,
    listener: Parameters<RemoteHandlers["subscribe"]>[1],
  ): () => void {
    return this.local.subscribe(channel, listener);
  }

  publish(channel: string, ...args: readonly unknown[]): void {
    this.local.publish(channel, ...args);
  }
}

/**
 * 包一层（装配面用法不变：返回的仍是 `RemoteHandlers`）。
 * @param app - 应用。
 * @returns 同形状的调用面。
 */
export function gatewayHandlers(app: App): RemoteHandlers {
  return new GatewayHandlers(app);
}

/**
 * 从抛出值上读一个字符串字段（上游 `RemoteError` 的 `code` / `message`）。
 * @param error - `catch` 拿到的值。
 * @param key - 字段名。
 * @returns 字段值；不是那个形状时 `undefined`。
 */
function thrownFieldOf(error: unknown, key: string): string | undefined {
  if (typeof error !== "object" || error === null || !Object.hasOwn(error, key)) return undefined;
  const field: unknown = Reflect.get(error, key);
  return typeof field === "string" ? field : undefined;
}
