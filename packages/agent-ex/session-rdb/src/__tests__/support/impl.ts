// 用例里「按实现面读」的唯一入口：契约令牌拿到的东西要先证明它**就是**本包那份实现，再当实现用。
//
// 为什么不是一句 `as Impl`：装配装错（换成别的实现、或行压根没装上）时，断言会让类型照旧成立，
// 症状要等到运行期某次调用才出（`undefined is not a function`），报错点离病因很远。`instanceof` 当场就炸。
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import { SessionPersistenceRdb, SessionQueryRdb } from "@morlay/session-rdb";

/**
 * 把一个值按**实现类**判一次。
 * @param Ctor - 实现类（`instanceof` 右边）。
 * @param value - 待判的值（通常来自 `app.get(令牌)` 或 `ctx.<服务>`）。
 * @param what - 出错信息里的上下文（`sessionPersistence` / `sessionQuery`）。
 * @returns 同一个值，按实现类看。
 * @throws 值不是这个类的实例（装配装错了，或换了实现）。
 */
export function implOf<T>(Ctor: new (...args: never[]) => T, value: unknown, what: string): T {
  if (!(value instanceof Ctor)) {
    throw new TypeError(`[session-rdb test] ${what}：装配出来的不是 ${Ctor.name}`);
  }
  return value;
}

/**
 * `sessionPersistence` 的 RDB 实现面。
 * @param value - 任意来源（`app.get(SessionPersistence)` / `ctx.sessionPersistence`）。
 * @returns `SessionPersistenceRdb`。
 */
export function persistenceOf(value: unknown): SessionPersistenceRdb {
  return implOf(SessionPersistenceRdb, value, "sessionPersistence");
}

/**
 * 从装配好的容器取 RDB 持久化实现。
 *
 * 参数只声明**用到的那一格**（`get(令牌)`）：`App` 与 `support/host.ts` 的 `MountedRows` 都直接可用，
 * 不必为「谁更像 App」写适配。
 * @param host - 装配容器（`App` / `MountedRows`）。
 * @returns `SessionPersistenceRdb`。
 */
export function rdbOf(host: { get(token: typeof SessionPersistence): unknown }): SessionPersistenceRdb {
  return persistenceOf(host.get(SessionPersistence));
}

/**
 * `sessionQuery` 的 RDB 实现面。
 * @param value - 任意来源（`app.get(SessionQuery)`）。
 * @returns `SessionQueryRdb`。
 */
export function queryOf(value: unknown): SessionQueryRdb {
  return implOf(SessionQueryRdb, value, "sessionQuery");
}
