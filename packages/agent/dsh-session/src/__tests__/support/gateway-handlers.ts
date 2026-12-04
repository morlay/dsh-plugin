// 测试用：把 `typertGateway` 包成 `RemoteHandlers` 的形状。
//
// 为什么需要：`session/*` 现在由**上游** `SessionController` 提供、经 `typertGateway` 分派，
// 而我们的 handler 表只剩自研端点（`workspace/*` 等）。spec 里凡是 `handlers.invoke("session/…")`
// 的地方都要走 gateway；与其每处各写一遍，不如共用这一份。
import { RemoteHandlers, TypertGateway } from "@morlay/zephyr-app";
import type { App } from "@morlay/zephyr";

/**
 * spec 用的 `RemoteHandlers` 替身：**只实现 `invoke`**，其余面明确抛「本 spec 不用」。
 *
 * 为什么要一个真子类而不是对象字面量：`RemoteHandlers` 是抽象类，注册/流/订阅面在这份 spec 里
 * 一次都不会被调到——写成会抛的成员，比把半个对象断言成它更能说明「这份替身只服务 `invoke`」。
 */
class GatewayHandlersShim extends RemoteHandlers {
  /**
   * @param invokeOf - 本 spec 真正要的那一面（先自研表、再 gateway 分派）。
   */
  constructor(
    private readonly invokeOf: (
      endpoint: string,
      args: Readonly<Record<string, unknown>>,
    ) => Promise<unknown>,
  ) {
    super();
  }

  override async invoke(
    endpoint: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    return await this.invokeOf(endpoint, args);
  }

  override register(): () => void {
    throw new Error("[spec] 这份替身没有注册面");
  }

  override registerStream(): () => void {
    throw new Error("[spec] 这份替身没有流注册面");
  }

  override has(): boolean {
    throw new Error("[spec] 这份替身没有 has");
  }

  override stream(): AsyncIterable<unknown> {
    throw new Error("[spec] 这份替身没有流面");
  }

  override subscribe(): () => void {
    throw new Error("[spec] 这份替身没有订阅面");
  }

  override publish(): void {
    throw new Error("[spec] 这份替身没有发布面");
  }
}
/**
 * `typertGateway.invoke` 的入参（上游那张表按 `namespace` / `method` 分派，`peer` 是调用方身份）。
 * @param endpoint - `session/xxx` 形式的端点名。
 * @param args - 调用参数。
 * @param peer - 调用方身份。
 * @returns 分派入参。
 * @throws 端点名里没有 `/`（gateway 分不出来）。
 */
function invocationOf(
  endpoint: string,
  args: Readonly<Record<string, unknown>>,
  peer: { readonly id: string; readonly signal: AbortSignal; readonly interactions: string; readonly principal: { readonly kind: string; readonly id: string } },
): Parameters<TypertGateway["invoke"]>[0] {
  const at = endpoint.indexOf("/");
  if (at <= 0) throw new TypeError(`[spec] 端点名没有命名空间：${endpoint}`);
  const invocation = {
    namespace: endpoint.slice(0, at),
    method: endpoint.slice(at + 1),
    args,
    peer,
  };
  if (!isInvocation(invocation)) throw new TypeError(`[spec] 分派入参形状不对：${endpoint}`);
  return invocation;
}

/**
 * 判据：值能当 gateway 的分派入参（namespace / method / args / peer 四格都在）。
 * @param value - 候选值。
 * @returns 能不能当分派入参。
 */
function isInvocation(value: unknown): value is Parameters<TypertGateway["invoke"]>[0] {
  if (typeof value !== "object" || value === null) return false;
  return ["namespace", "method", "args", "peer"].every((key) => Reflect.get(value, key) !== undefined);
}

/**
 * 读一个字符串成员（`catch` 到的值与上游错误都是外部形状）。
 * @param holder - 任意值。
 * @param key - 成员名。
 * @returns 字符串，或 `undefined`。
 */
function stringOf(holder: unknown, key: PropertyKey): string | undefined {
  const value = typeof holder === "object" && holder !== null ? Reflect.get(holder, key) : undefined;
  return typeof value === "string" ? value : undefined;
}
/**
 * 包一层：先查本应用的 handler 表（自研端点），"没有实现"时交给 `typertGateway`（上游 `@Remote` 服务）。
 *
 * 上游方法用**抛 `RemoteError`** 表达业务失败，这里折成 wire 的错误包装，既有的
 * `errorCodeOf(...)` 断言因此继续有效。
 * @param app - 应用。
 * @returns 同形状的调用面。
 */
export function gatewayHandlers(app: App): RemoteHandlers {
  const local = app.get(RemoteHandlers);
  const gateway = app.get(TypertGateway);
  const peer = {
    id: "spec",
    signal: new AbortController().signal,
    interactions: "answer",
    // 上游分派前读 `peer.principal.kind`（资源准入用）。
    principal: { kind: "browser", id: "spec" },
  };
  return new GatewayHandlersShim(async (endpoint, args) => {
    // 先查自研 handler 表（`workspace/*` 这类还在我们这边），"没有实现"才交给 gateway。
    try {
      return await local.invoke(endpoint, args);
    } catch (error) {
      if (!/没有实现/.test(String(error))) throw error;
    }
    try {
      return await gateway.invoke(invocationOf(endpoint, args, peer));
    } catch (error) {
      return {
        ok: false,
        error: {
          code: stringOf(error, "code") ?? "gateway/internal",
          message: stringOf(error, "message") ?? String(error),
        },
      };
    }
  });
}