// 外部形状的入口守卫：`unknown` 到底能不能当对象用，本包只在这里判一次。
//
// 三处来源都用它：JSON 文本解析结果（`json` 列）、驱动给的行（投影 / `RETURNING`）、
// `PRAGMA` / 结构探测的返回值。判不过就由调用方抛带上下文的错——不在下游 `as` 一个形状。
export function isRecord(value: unknown): value is Record<string, unknown> {
  // 数组也是对象：`alias in row` 对数组恒假（别名不是下标），这里一并排除，语义更紧。
  return typeof value === "object" && value !== null && !Array.isArray(value);
}