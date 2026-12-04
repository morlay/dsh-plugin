// 读**外部形状**（日志里的 `data`、工具定义、上游派发的 actor、`agent.ctx`）之前先收窄成"一层普通对象"。
//
// 为什么单独一份：这几处都在同一条边界上——形状不归本包定，值却要按字段读。收窄用类型守卫（`is`），
// 于是调用点拿到的是判过的类型，不需要断言；判不过就返回 `undefined`，由读的一方决定是抛还是当没有。

/**
 * 这个值是不是一层普通对象（不是 `null`、不是数组、不是函数）。
 * @param value - 待判的值。
 * @returns 是普通对象为 `true`。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
