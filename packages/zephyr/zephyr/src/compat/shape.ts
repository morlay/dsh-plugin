// 外部形状的**读口**：值来自上游 cordis、反射（构造面 / symbol 键）或用户 config 时，一律经这里取值并校验。
//
// 为什么这一层在 `zephyr` 里也有一份：本包是框架内核，`no-unsafe-type-assertion` 对「读外部形状」同样不允许
// `as`——判据因此写成函数，而不是散在调用点的断言。

/** 值是不是可按 key 读的对象（`null` 之外的对象，函数也算：它有静态成员）。 */
export function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/**
 * 读一个属性 / symbol 键（继承链上的也算）——替代 `(x as { a?: T }).a` 那种断言。
 * @param holder - 任意值（不是对象时给 `undefined`）。
 * @param key - 属性名或 symbol 键。
 * @returns 读到的值，或 `undefined`。
 */
export function propertyOf(holder: unknown, key: PropertyKey): unknown {
  return isObjectLike(holder) ? Reflect.get(holder, key) : undefined;
}

/**
 * 把 `unknown` 收成 `Record<string, unknown>` 的判据。
 * @param value - 任意值。
 * @returns 是不是可按 key 读的对象。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 取一个 `Record<string, unknown>`；不是就抛（带调用方给的信息）。
 * @param value - 任意值。
 * @param what - 出错文案里的「这是什么」。
 * @returns 同一个对象，收成 record。
 * @throws 值不是对象。
 */
export function recordOf(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${what} 不是对象（拿到 ${typeof value}）`);
  return value;
}

/**
 * 一个值上的函数面：先判 `typeof === "function"`，再包成带类型的调用口（`this` 绑回 holder）。
 * @param holder - 函数所在的对象。
 * @param key - 属性名。
 * @returns 调用口；该属性不是函数时 `undefined`。
 */
export function callableOf(
  holder: unknown,
  key: PropertyKey,
): ((...args: readonly unknown[]) => unknown) | undefined {
  const target = propertyOf(holder, key);
  if (typeof target !== "function") return undefined;
  return (...args: readonly unknown[]): unknown => Reflect.apply(target, holder, args);
}

/**
 * 取一个字符串清单（`unknown` → `readonly string[]`）。
 * @param value - 反射读到的值。
 * @returns 是不是字符串数组。
 */
export function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

/**
 * 值是不是 thenable（`await` 能用）。
 * @param value - 候选值。
 * @returns 有没有 `then` 函数。
 */
export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return isObjectLike(value) && typeof Reflect.get(value, "then") === "function";
}

/**
 * `catch` 到的值 → `Error`（不是 `Error` 就包一层）。
 * @param value - `catch` 到的值。
 * @returns 一个 `Error`。
 */
export function errorOf(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * 一个值得人读文案（`Error` 取 `message`，其余 `String(...)`）。
 * @param value - 任意值。
 * @returns 文案。
 */
export function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}