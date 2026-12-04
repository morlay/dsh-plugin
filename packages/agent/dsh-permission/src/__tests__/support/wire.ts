// wire 应答与「外部形状」的读取工具：`JSON.parse` 与 `RemoteHandlers.invoke` 都交回没有类型的值，
// 用例要按路径读到判据要的那一层——这里把「读不到就是 `undefined`」写成一次，调用点不再断言。

/**
 * 按路径读一层（`at(value, "result", "value")`）。
 *
 * 路径上任何一段不是对象就给 `undefined`：判据自己会表达「这一层应该在」，
 * 而读取这一步只回答「读到什么」。
 * @param value - 起点值（通常是 `JSON.parse` 或 `invoke` 的结果）。
 * @param path - 依次下钻的键。
 * @returns 该层读到的值，或 `undefined`。
 */
export function at(value: unknown, ...path: readonly string[]): unknown {
  let cursor: unknown = value;
  for (const key of path) {
    if (typeof cursor !== "object" || cursor === null) return undefined;
    cursor = Reflect.get(cursor, key);
  }
  return cursor;
}

/**
 * 一组条目里某个字符串字段的取值（读不到的那一条给 `undefined`，位置保持不变）。
 * @param value - 候选数组。
 * @param key - 条目里要读的字段名。
 * @returns 取值列表；不是数组时给 `undefined`。
 */
export function stringsAt(value: unknown, key: string): readonly (string | undefined)[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((entry) => {
    const field = at(entry, key);
    return typeof field === "string" ? field : undefined;
  });
}
