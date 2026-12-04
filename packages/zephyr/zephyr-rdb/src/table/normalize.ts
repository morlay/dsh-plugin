import type { ColumnDef, TableDef } from "../defs.ts";
import { isRecord } from "../record.ts";

// SQLite 没开 BigInt 读时 integer 列回 number，PostgreSQL 的 `numeric` 文本回 string：
// 这两种才能确定地转成 BigInt。别的类型（对象 / 布尔）到这一步说明列声明与库对不上，得报出来。
function bigintOf(value: unknown): bigint {
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") {
    return BigInt(value);
  }
  throw new Error(`zephyr-rdb: bigint 列读到 ${typeof value}，无法归成 BigInt`);
}

// 一列读回来的值归一：声明给调用方的 `ColumnValue` 只有一种答案，所以所有读路径
// （投影查询、`RETURNING`）都过这里——同一个 home，同一个结果。
//
// SQLite 打开语句级 BigInt 读取后，同一语句里的 INTEGER 列也回 `bigint`：`integer` / `serial`
// 列在这里退回 `number`，等于「只有 bigint 列是 BigInt」，类型不会从一列扩散到整行。
export function normalizeValue(column: ColumnDef | undefined, value: unknown): unknown {
  if (column === undefined || value === null || value === undefined) return value;
  switch (column.type) {
    case "bigint":
      return typeof value === "bigint" ? value : bigintOf(value);
    case "boolean":
      if (typeof value === "bigint") return value !== 0n;
      return typeof value === "number" ? value !== 0 : value;
    case "integer":
    case "serial":
      return typeof value === "bigint" ? Number(value) : value;
    case "json":
      // SQLite 存 TEXT（驱动给字符串）；PostgreSQL 的 JSONB 由驱动直接解析成对象。
      return typeof value === "string" ? (JSON.parse(value) as unknown) : value;
    // 显式列出剩下两种（驱动给什么就是什么）：新增 `ColumnType` 时这里编译期就红，
    // 不会静默走「原样返回」而漏掉归一。
    case "blob":
    case "text":
      return value;
  }
  // 未知列类型原样返回（`ColumnDef["type"]` 是开放类型；与 `blob` / `text` 同一口径）。
  return value;
}

// 行是驱动给的对象：判成对象之后就按普通记录改（`T & Record<string, unknown>` 是泛型交叉，只能读不能写），
// 改的是同一个对象，调用方拿到的 `T[]` 内容跟着变。
function rowRecord(table: TableDef, row: unknown): Record<string, unknown> {
  if (!isRecord(row)) throw new Error(`zephyr-rdb: "${table.name}" 的 RETURNING 行不是对象`);
  return row;
}

/** 写入语句拿回来的行（`RETURNING`）：与投影查询给同一套值类型。 */
export function normalizeReturning<T>(
  table: TableDef,
  columns: readonly string[] | undefined,
  rows: T[],
): T[] {
  if (columns === undefined || columns.length === 0) return rows;
  for (const row of rows) {
    const record = rowRecord(table, row);
    for (const name of columns) record[name] = normalizeValue(table.columns[name], record[name]);
  }
  return rows;
}
