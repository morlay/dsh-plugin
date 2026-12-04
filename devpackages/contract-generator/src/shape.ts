// **外部形状的收窄入口**：`package-exports.json` 是生成物（外部形状），字段值一律当 `unknown`，
// 取字段必须过这里的读口。读不到就是 `undefined`，不猜、不写断言——于是「某字段是数组 / 是字符串」
// 这类判断只有一处出口。
//
// 与 `@local/typert-generator` 的 `ast.ts` 同一个手法（那边是 AST 节点，这边是 JSON）。

/** 字段表（JSON 对象）。 */
export type Node = Record<string, unknown>;

/**
 * 值是不是字段表（`null` 与数组都不算）。
 * @param value - 待判的值。
 * @returns 是则为 true。
 */
export function isRecord(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 顺着一串字段取值。
 * @param target - 起点。
 * @param path - 字段路径。
 * @returns 值；中间断了给 `undefined`。
 */
export function fieldValue(target: unknown, ...path: readonly string[]): unknown {
  let current: unknown = target;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

/**
 * 顺着一串字段取字符串。
 * @param target - 起点。
 * @param path - 字段路径。
 * @returns 字符串；不是字符串给 `undefined`。
 */
export function fieldText(target: unknown, ...path: readonly string[]): string | undefined {
  const value = fieldValue(target, ...path);
  return typeof value === "string" ? value : undefined;
}

/**
 * 顺着一串字段取字段表。
 * @param target - 起点。
 * @param path - 字段路径。
 * @returns 字段表；不是字段表给 `undefined`。
 */
export function fieldRecord(target: unknown, ...path: readonly string[]): Node | undefined {
  const value = fieldValue(target, ...path);
  return isRecord(value) ? value : undefined;
}

/**
 * 顺着一串字段取字符串数组。
 * @param target - 起点。
 * @param path - 字段路径。
 * @returns 只留字符串项的数组；不是数组给 `undefined`。
 */
export function fieldStrings(target: unknown, ...path: readonly string[]): string[] | undefined {
  const value = fieldValue(target, ...path);
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}
