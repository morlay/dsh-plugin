// 外部形状的**读口**：AST 节点、`package.json`、`pnpm` 的 `--json` 输出、report 表——这些值没有静态类型，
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
 * 取一张表；不是表就抛（带调用方给的信息）。
 * @param value - 任意值。
 * @param what - 出错文案里的「这是什么」。
 * @returns 同一张表。
 * @throws 值不是表。
 */
export function recordOf(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${what} 不是表（拿到 ${typeof value}）`);
  return value;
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
 * 读一个值上的数组成员（每项都是字符串才算）。
 * @param holder - 任意值。
 * @param key - 成员名。
 * @returns 字符串数组，或 `undefined`。
 */
export function stringListOf(holder: unknown, key: PropertyKey): string[] | undefined {
  const value = propertyOf(holder, key);
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string")
    ? value
    : undefined;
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
 * 一张表成员（没有就是 `undefined`：用于 `{ ...maybe }` 这种铺开）。
 * @param value - 读到的值。
 * @returns 表，或 `undefined`。
 */
export function recordOfOrUndefined(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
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
 * 判据：值是不是一个带字符串 `type` 的 AST 节点（oxc / acorn 的节点都按这一条认）。
 * @param value - 任意值。
 * @returns 是不是带 `type` 的对象。
 */
export function isAstNode(value: unknown): value is { readonly type: string } {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "type") === "string";
}

/**
 * 取一个 AST 节点（不是就抛）。
 * @param value - 候选值。
 * @param what - 出错文案里的「这是哪一步」。
 * @returns 节点。
 * @throws 它不是节点。
 */
export function astNodeOf(value: unknown, what: string): { readonly type: string } {
  if (!isAstNode(value)) throw new TypeError(`${what} 不是 AST 节点（拿到 ${typeof value}）`);
  return value;
}

/**
 * 一个值得人读文案（`Error` 取 `message`，其余 `String(...)`）。
 * @param value - 任意值。
 * @returns 文案。
 */
export function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/**
 * `catch` 到的值 → `Error`（不是 `Error` 就包一层）。
 * @param value - `catch` 到的值。
 * @returns 一个 `Error`。
 */
export function errorOf(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}
