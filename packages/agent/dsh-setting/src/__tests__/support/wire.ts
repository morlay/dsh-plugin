// wire 读数与运行期面的**按路径读**：`handlers.invoke` / `JSON.parse` / `ctx.get` 交回的都是没有类型的值，
// 用例要读到某一层——这里把「读不到就是 `undefined`」写成一次，调用点不再声明形状再断言。

/**
 * 按路径读一层（`at(body, "result", "value")`）。
 *
 * 路径上任何一段不是对象就给 `undefined`：判据自己会表达「这一层应该在」，读取这一步只回答「读到什么」。
 * @param value - 起点值。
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
 * 一个值够不够当某个运行期面：指定名字的成员都是函数。
 * @param value - 待判的值。
 * @param names - 必须存在的成员名。
 * @returns 都够为 `true`。
 */
export function hasMethods(value: unknown, names: readonly string[]): boolean {
  if (typeof value !== "object" || value === null) return false;
  return names.every((name) => typeof Reflect.get(value, name) === "function");
}
