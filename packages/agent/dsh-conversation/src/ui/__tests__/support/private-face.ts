// 读 TS `private` 成员：运行期它就是普通属性，`Reflect.get` 是正常入口。
//
// 为什么需要：有几条判据必须看**实现内部**（`SidebarRightDefault` 的 `core` / `host`、座位的 `injected()`），
// 而那些成员没进契约。写 `as unknown as { … }` 等于把「它是什么形状」变成没人检查的假设——
// 上游一改字段名，断言就在 `undefined` 上继续跑。这里一律「取出来 → 判形状 → 收窄」。
import { isRecord } from "../../../__tests__/support/wire.ts";

/**
 * 读一个成员（不存在就是 `undefined`）。
 * @param target - 被读的对象。
 * @param name - 成员名。
 * @returns 该成员的值。
 */
export function memberOf(target: object, name: string): unknown {
  return Reflect.get(target, name);
}

/**
 * 读一个**方法**成员并判它真的可调用。
 * @param target - 被读的对象。
 * @param name - 方法名。
 * @param where - 报错时说清是哪一行的面（`SidebarRightDefault` 之类）。
 * @returns 方法（调用时用 `Reflect.apply` 带上原来的 `this`）。
 * @throws 成员不在或不是函数时。
 */
export function methodOf(
  target: object,
  name: string,
  where: string,
): (...args: unknown[]) => unknown {
  const value: unknown = Reflect.get(target, name);
  if (!isCallable(value)) throw new Error(`${where} 上没有 ${name}：装配面变了？`);
  return value;
}

/**
 * 判一个可调用值（`typeof === "function"` 的收窄：`Function` 交不出调用签名，得自己判）。
 * @param value - 待判的值。
 * @returns 是不是可调用。
 */
function isCallable(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === "function";
}

/**
 * 读一个**对象**成员并判它真的是表。
 * @param target - 被读的对象。
 * @param name - 成员名。
 * @param where - 报错时说清是哪一行的面。
 * @returns 那张表。
 * @throws 成员不在或不是对象时。
 */
export function faceOf(
  target: object,
  name: string,
  where: string,
): Record<string, unknown> {
  const value: unknown = Reflect.get(target, name);
  if (!isRecord(value)) throw new Error(`${where} 上没有 ${name} 这张表：装配面变了？`);
  return value;
}
