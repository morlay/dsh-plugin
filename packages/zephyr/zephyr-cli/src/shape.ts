// 外部形状的**读口**：`import()` 到的模块面、`package.json`、pnpm 抛的 errno——这些值没有静态类型，
// 一律经这里取值并校验（本包的 `no-unsafe-type-assertion` 全靠它）。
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
 * 一个值的 errno 码（`NodeJS.ErrnoException` 的 `code`）。
 * @param value - `catch` 到的值。
 * @returns 码，或 `undefined`。
 */
export function errnoCodeOf(value: unknown): string | undefined {
  return stringOf(value, "code");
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
