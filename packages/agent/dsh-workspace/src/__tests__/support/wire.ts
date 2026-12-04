// wire 读数的**按路径读**：`handlers.invoke` / `handlers.stream` 交回的是 `unknown`（宿主 wire 形状），
// 用例要读到某一层——这里把「读不到就是 `undefined`」写成一次，调用点不再声明形状再断言。

/**
 * 按路径读一层（`at(frame, "value", "type")`）。
 *
 * 路径上任何一段不是对象就给 `undefined`：判据自己会表达「这一层应该在」，读取这一步只回答「读到什么」。
 * @param value - 起点值（`JSON.parse` / `invoke` / `iterator.next()` 的读数）。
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
 * 一个异步可迭代面（`handlers.stream` 的真类型是 `AsyncIterable | undefined`：请求没落到 handler 才没有流）。
 * @param value - `handlers.stream(...)` 的返回值。
 * @param what - 端点名（报错用）。
 * @returns 同一个可迭代面。
 * @throws Error 没有交回流。
 */
export function streamOf<T>(value: AsyncIterable<T> | undefined, what: string): AsyncIterable<T> {
  if (value === undefined) throw new Error(`${what} 没有交回流`);
  return value;
}
