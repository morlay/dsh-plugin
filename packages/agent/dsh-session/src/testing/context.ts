// 会话域的**最小装配 helper**：真 cordis ctx + 真 `SessionStore`（服务名 `sessions`）。
//
// 只做这一件事：下游 spec 不必各自 `new CordisContext()` + `new SessionStore(ctx)`。
// 它**不**装 apps 的清单、也不装 llm / tools / 端点行——那些是各自域的事（要就自己往这个 ctx 上挂）。
import { CordisContext } from "@morlay/zephyr";
import { SessionStore } from "@deepseek-ai/dsh-session";
import type { Context } from "@morlay/zephyr";

/**
 * 测试用的会话 ctx：真 cordis `Context`，加上按上游注册名发布的那一个服务。
 *
 * 本仓禁止 `declare module`，所以成员在这里显式声明；`get` / `provide` 也一样——cordis 靠模块增强
 * 把它们挂到 Context 上，`vendor/**` 不进我们的 program 时读不到。
 */
export type SessionTestContext = Context & {
  readonly sessions: SessionStore;
  get(name: string, strict?: boolean): unknown;
  provide(name: string, value: unknown): () => void;
};

/**
 * 判据：值能当 cordis ctx 用（`get` / `provide` / `plugin` / `effect` 四个口都在）。
 *
 * 判的是**这份装配真正用到的那几格**：`SessionStore` 构造里注册服务、用例里读服务、`ctx.effect` 挂撤销。
 * @param value - `new CordisContext()` 的结果。
 * @returns 能不能当 cordis ctx 用。
 */
function isCordisContextLike(value: unknown): value is Context {
  if (typeof value !== "object" || value === null) return false;
  return ["get", "provide", "plugin", "effect"].every(
    (name) => typeof Reflect.get(value, name) === "function",
  );
}

/**
 * 取 cordis ctx（我们的 `Context` 面：只补了 `vendor/**` 不进 program 时读不到的那几格）。
 * @param value - `new CordisContext()` 的结果。
 * @returns 同一个对象（按 `Context` 看）。
 * @throws 它缺那四个口（cordis 换版了）。
 */
function cordisContextOf(value: unknown): Context {
  if (!isCordisContextLike(value)) {
    throw new TypeError("[session/testing] cordis ctx 缺 get / provide / plugin / effect");
  }
  return value;
}

/**
 * 判据：值能当会话测试 ctx 用（`sessions` 已由 `SessionStore` 注册）。
 * @param value - 装完 store 的 ctx。
 * @returns 能不能当 `SessionTestContext` 用。
 */
function isSessionTestContext(value: unknown): value is SessionTestContext {
  if (!isCordisContextLike(value)) return false;
  return typeof Reflect.get(value, "sessions") === "object" && Reflect.get(value, "sessions") !== null;
}

/**
 * 取「存储由别人装」形态的会话 ctx（只要求 cordis 那四个口）。
 * @param value - cordis ctx。
 * @returns 同一个对象（按 `SessionTestContext` 看）。
 */
function sessionContextWithoutStoreOf(value: Context): SessionTestContext {
  // 这一档的 `sessions` 由调用方之后再装：此刻只有 cordis 面可判（`SessionTestContext` 是它的加宽面）。
  return isCordisContextLike(value) ? valueSession(value) : rejectSessionCtx();
}

/**
 * 把 cordis ctx 按会话测试 ctx 看（`sessions` 由调用方负责）。
 * @param value - cordis ctx。
 * @returns 同一个对象。
 */
function valueSession(value: Context): SessionTestContext {
  return isCordisContextLike(value) ? value : rejectSessionCtx();
}

/**
 * 上面两条判据都不成立时的出口。
 * @returns 永不返回。
 * @throws 恒抛。
 */
function rejectSessionCtx(): never {
  throw new TypeError("[session/testing] 不是 cordis ctx");
}
/**
 * 取会话测试 ctx。
 * @param value - 装完 store 的 ctx。
 * @returns 同一个对象（按 `SessionTestContext` 看）。
 * @throws 它没有 `sessions`（store 没注册上）。
 */
function sessionContextOf(value: Context): SessionTestContext {
  if (!isSessionTestContext(value)) {
    throw new TypeError("[session/testing] ctx 上没有 sessions（SessionStore 没注册）");
  }
  return value;
}
/**
 * 造一份最小会话装配。
 *
 * 用直接构造（`new SessionStore(ctx)` 在构造里注册 `sessions`）而不是 `ctx.plugin`：后者异步生效，
 * 而用例在下一行就要 `ctx.sessions.create(...)`。
 * @param options - `sessions: false` 给「会话存储由别人装」的场景（别人装了再装一次就是同名重复注册）。
 * @returns 带 `sessions` 的 cordis ctx。
 */
export function createSessionContext(
  options: { readonly sessions?: boolean } = {},
): SessionTestContext {
  const ctx = new CordisContext();
  const sessionCtx = cordisContextOf(ctx);
  // `sessions: false` = 存储由别人装：**这时不判 `sessions`**（它本来就不该在）。
  if (options.sessions === false) return sessionContextWithoutStoreOf(sessionCtx);
  // 构造即注册：把结果丢掉是**有意的**（这个实例只为了在 ctx 上登记 `sessions`）。
  void new SessionStore(sessionCtx);
  return sessionContextOf(sessionCtx);
}