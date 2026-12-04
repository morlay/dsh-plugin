// 外部形状的入口守卫：盘上的 JSON（`f_data` / `f_surface_op`）、上游私有内存里的对象，
// 到底能不能当记录用，本包只在这里判一次；判不过由调用方抛带上下文的错。

// 数组也是对象，但它没有「字段」可言：这里一并排除，语义比 `typeof === 'object'` 更紧。
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 记录视图（不抛）：值已经有声明类型时用它——直接 `isRecord(值)` 只会得到「声明类型 & 记录」的交集，
 * 字段读出来还是声明类型（`delete` / 改字段都会被声明卡住）。`unknown` 进、记录出，才是盘上那份 JSON 的样子。
 *
 * @param value - 待判的值。
 * @returns 同一个对象的记录视图；不是对象时 `undefined`。
 */
export function recordView(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

/**
 * 取一条记录；不是记录就 fail loud（带上调用方给的上下文）。
 *
 * @param value - 待判的值（JSON 解析结果、驱动给的行、上游私有内存）。
 * @param what - 出错信息里的上下文（`<谁>:<哪里>`）。
 * @returns 同一个对象的记录视图（可读写字段）。
 */
export function recordOf(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`session-rdb: ${what} 不是对象（读到 ${value === null ? "null" : typeof value}）`);
  }
  return value;
}
