// 适配行的**行配置读法**：装配清单给的是局部配置，上游要的是它自己那份 `Config`。
//
// 这条边上只做两件事：把 `rowConfig`（基类接住的 `unknown`）收成一张普通表，再交给上游那份
// schema 规范化。不在这里断言——断言一旦写错，症状是上游构造里读到 `undefined`，离装配点很远。

/**
 * 行配置收成一张普通表（`undefined` / `null` 就是「没配」，给空表）。
 * @param raw - 基类接住的 `rowConfig`。
 * @returns 字段名 → 值。
 * @throws 行配置存在但不是对象时（清单写错，别静默当没配）。
 */
export function plainRecordOf(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (!isPlainRecord(raw)) {
    throw new Error(`行配置必须是对象，实际拿到 ${Array.isArray(raw) ? "数组" : typeof raw}`);
  }
  return raw;
}

/**
 * 运行期判一张普通表（数组与 `null` 都不算）。
 * @param value - 待判的值。
 * @returns 是不是「字符串键 → 值」的表。
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
