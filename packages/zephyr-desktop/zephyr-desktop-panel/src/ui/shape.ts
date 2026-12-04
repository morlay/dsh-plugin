// 外部形状的**读口**：`globalThis` 上的桥、DOM 矩形、IPC/桥的回包——这些值没有静态类型，一律经这里判。
//
// 与 `zephyr` / `zephyr-app` / `zephyr-dev` / `desktop-shell` 里那份同名模块同一口径。

/** 值是不是可按 key 读的对象（`null` 之外的对象，函数也算）。 */
export function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/**
 * 判据：值是不是一张表。
 * @param value - 任意值。
 * @returns 是不是表。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 读一个属性 / symbol 键。
 * @param holder - 任意值。
 * @param key - 键。
 * @returns 读到的值，或 `undefined`。
 */
export function propertyOf(holder: unknown, key: PropertyKey): unknown {
  return isObjectLike(holder) ? Reflect.get(holder, key) : undefined;
}

/**
 * 读一个值上的字符串成员（类型不对当没有）。
 * @param holder - 任意值。
 * @param key - 成员名。
 * @returns 字符串，或 `undefined`。
 */
export function stringOf(holder: unknown, key: PropertyKey): string | undefined {
  const value = propertyOf(holder, key);
  return typeof value === "string" ? value : undefined;
}

/**
 * 读一个值上的函数成员（`this` 绑回 holder）。
 * @param holder - 任意值。
 * @param key - 成员名。
 * @returns 调用口，或 `undefined`。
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
 * 读一个值上的数字成员（类型不对当没有）。
 * @param holder - 任意值。
 * @param key - 成员名。
 * @returns 数字，或 `undefined`。
 */
export function numberOf(holder: unknown, key: PropertyKey): number | undefined {
  const value = propertyOf(holder, key);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
