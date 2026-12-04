// 抛出值 → 一行摘要。
//
// `catch` 里拿到的是 `unknown`：可能是个 `Error`，也可能是字符串、是跨 realm 的 Error（`instanceof`
// 为 false）。三种都得有话说，所以判一次再取 `message`——不写 `(error as Error).message`。

/**
 * 把抛出值折成一行摘要。
 * @param error - `catch` 拿到的值。
 * @returns `Error` 给 `message`，其余给 `String(value)`。
 */
export function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
