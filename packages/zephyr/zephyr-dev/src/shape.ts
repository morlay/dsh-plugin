// 外部形状的**读口**：包的 `package.json`、缓存清单、`.files.json`、用户 config——这些值没有静态类型，
// 一律经这里取值并校验。判据写成函数而不是调用点的 `as`（本包的 `no-unsafe-type-assertion` 全靠它）。
//
// 与 `zephyr` / `zephyr-app` 里那份同名模块同一口径：框架层每个包自带，避免内核把工具函数当 API 暴露。

import { readFile } from "node:fs/promises";

/** 值是不是可按 key 读的对象（`null` 之外的对象，函数也算：它有静态成员）。 */
export function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/**
 * 判据：值是不是一张表（`JSON.parse` 的结果、`require` 的模块面都是这一面）。
 * @param value - 任意值。
 * @returns 是不是表。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 判据：值是不是一个带字符串 `type` 的节点（AST 与「形状像 AST」的外部对象都按这一条认）。
 * @param value - 任意值。
 * @returns 是不是带 `type` 的对象。
 */
export function isAstNode(value: unknown): value is { readonly type: string } {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "type") === "string";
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
 * 读一个值上的数组成员，且每项都是字符串。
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
 * 一段 JSON 文本 → 表（解析不了就抛：调用点自己决定是否兜底）。
 * @param text - JSON 文本。
 * @param what - 出错文案里的「这是哪个文件」。
 * @returns 解析出来的表。
 * @throws 不是合法 JSON，或根不是表。
 */
export function jsonRecordOf(text: string, what: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new TypeError(`${what} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return recordOf(parsed, what);
}

/**
 * 读一个 JSON 文件并当表用（读不到 / 解析不了给空表）。
 *
 * 这些调用点的既有语义就是「缺文件当作没有内容」：`package.json` 可能是老包、缓存清单可能第一次跑，
 * 所以兜底在这里，取值仍然要判。
 * @param path - 文件路径。
 * @returns 表（读不到时是空表）。
 */
export async function jsonFileOf(path: string): Promise<Record<string, unknown>> {
  const text = await readFile(path, "utf8").catch(() => "{}");
  try {
    return jsonRecordOf(text, path);
  } catch {
    return {};
  }
}

/**
 * 同步读一个 JSON 文件并当表用（读不到 / 解析不了给空表）。
 * @param read - 读文件的实现（调用方给，便于测试替换）。
 * @returns 表。
 */
export function jsonFileSyncOf(read: () => string): Record<string, unknown> {
  let text: string;
  try {
    text = read();
  } catch {
    return {};
  }
  try {
    return jsonRecordOf(text, "JSON 文件");
  } catch {
    return {};
  }
}

/**
 * 一段 JSON 文本里的**字符串**（`JSON.parse` 后判「是字符串」）。
 * @param text - JSON 文本（例如 `"a\\nb"`）。
 * @returns 解析出来的字符串。
 * @throws 不是合法 JSON，或根不是字符串。
 */
export function stringJsonOf(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new TypeError(`不是合法 JSON：${messageOf(error)}`, { cause: error });
  }
  if (typeof parsed !== "string") throw new TypeError(`JSON 根不是字符串（拿到 ${typeof parsed}）`);
  return parsed;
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

/**
 * 一个值的 errno 码（`NodeJS.ErrnoException` 的 `code`）。
 * @param value - `catch` 到的值。
 * @returns 码，或 `undefined`。
 */
export function errnoCodeOf(value: unknown): string | undefined {
  return stringOf(value, "code");
}

/**
 * 一个值上的函数面（`this` 绑回 holder）。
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
