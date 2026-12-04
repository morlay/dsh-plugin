// 外部形状的**读口**：`require("electron")` 的返回值、`package.json`、`import()` 的模块面——
// 这些值没有静态类型，一律经这里判（本包的 `no-unsafe-type-assertion` 全靠它）。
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
 * 一张表成员；不是表就给空表（`package.json` 的 `dependencies` 这类可以缺）。
 * @param value - 读到的值。
 * @returns 表。
 */
export function recordOrEmpty(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/**
 * 一张「字符串 → 字符串」表；不是表的给空表，值不是字符串的键丢掉。
 * @param value - 读到的值。
 * @returns 表。
 */
export function stringRecordOf(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

/**
 * 一段 JSON 文本 → 表（解析不了就抛）。
 * @param text - JSON 文本。
 * @param what - 出错文案里的「这是哪个文件」。
 * @returns 表。
 * @throws 不是合法 JSON，或根不是表。
 */
export function jsonRecordOf(text: string, what: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new TypeError(`${what} 不是合法 JSON：${messageOf(error)}`, { cause: error });
  }
  if (!isRecord(parsed)) throw new TypeError(`${what} 的根不是对象`);
  return parsed;
}

/**
 * 一个值得人读文案（`Error` 取 `message`，其余 `String(...)`）。
 * @param value - 任意值。
 * @returns 文案。
 */
export function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
