// 用例里「按实现面读」的唯一入口：契约令牌拿到的东西先证明它**就是这个类**，再当它用。
//
// 为什么不是一句 `value as T`：装配装错（换成别的实现、或行压根没装上）时，断言会让类型照旧成立，
// 症状要等到运行期某次调用才出（`undefined is not a function`），报错点离病因很远；`instanceof` 当场就炸。
// 需要「只读其中一格」的地方直接传那个类的子面（例如 `SessionPersistenceRdb`），不必再造一个结构类型。

/**
 * 把一个值按实现类判一次。
 * @param Ctor - 实现类（`instanceof` 右边）。
 * @param value - 待判的值（通常来自 `app.get(令牌)` 或 `ctx.<服务>`）。
 * @param what - 出错信息里的上下文。
 * @returns 同一个值，按实现类看。
 * @throws 值不是这个类的实例（装配装错了，或换了实现）。
 */
export function asImpl<T>(Ctor: new (...args: never[]) => T, value: unknown, what: string): T {
  if (!(value instanceof Ctor)) {
    throw new TypeError(`[session-rdb test] ${what}：装配出来的不是 ${Ctor.name}`);
  }
  return value;
}
