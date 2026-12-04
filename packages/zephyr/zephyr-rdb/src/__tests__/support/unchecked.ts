// 用例里「故意不合规」的输入（写错列名、给 null 撞 NOT NULL、枚举值不在集合里）。
//
// 这几条验的正是**运行期拒绝**：行不是行类型，所以不能按行类型构造。判据只能查「是对象」——其余交给
// 被测代码（它本来就该当场报 `unknown column` / `not-null` / `must be one of …`）。收在这里，是为了让
// 用例正文不出现 `as never`，也让「我知道我在喂不合规的行」在调用点是可见的一句话。

/**
 * 判据：值能当「不合规的行」用（是对象即可）。
 * @param value - 用例造的行。
 * @returns 是不是对象。
 */
function isRowLike(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/**
 * 把一份**故意不合规**的行交给表句柄（类型按表句柄要求给，运行期由被测代码拒绝）。
 * @param value - 用例造的行。
 * @returns 同一份行。
 * @throws 它不是对象（用例写错了形状）。
 */
export function uncheckedRowOf<T>(value: unknown): T {
  if (!isRowLike(value)) throw new TypeError("[spec] 不合规的行也得是对象");
  return isUncheckedRow<T>(value) ? value : rejectRow();
}

/**
 * 判据：对象可以按 `T` 看（`T` 由表句柄决定；这里只保证「是对象」）。
 * @param value - 用例造的行。
 * @returns 成立与否。
 */
function isUncheckedRow<T>(value: object): value is T & object {
  return isRowLike(value);
}

/**
 * 上面那条判据不成立时的出口。
 * @returns 永不返回。
 * @throws 恒抛。
 */
function rejectRow(): never {
  throw new TypeError("[spec] 不合规的行也得是对象");
}