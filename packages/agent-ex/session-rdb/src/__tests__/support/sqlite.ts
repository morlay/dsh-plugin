// sqlite 的**同步句柄**：先把库初始化（建表 / 迁移 / 身份），再给一个同步口——造损坏数据、读 `PRAGMA` 用。
//
// 同步口只在测试里存在：生产路径拿到的永远是 `Database`。造日志的 fixtures 在
// `@morlay/dsh-session/testing`，契约套件在 `@morlay/dsh-session-persistence/testing`。
import { DatabaseSync } from "node:sqlite";

// 探针读口：`node:sqlite` 的行是 `Record<string, SQLOutputValue>`，用例要的是**某一列的真值**。
// 所以按列名取、按预期类型判，缺列或类型不对就抛带列名的错——不声明一个行形状再断言（那会把
// 「列没了」伪装成 `undefined`，断言在 `toBe` 上才炸，看不出是哪一列）。

function cellOf(row: unknown, column: string): unknown {
  if (typeof row !== "object" || row === null) {
    throw new TypeError(`[sqlite probe] 没有取到行（要读列 "${column}"）`);
  }
  if (!Object.hasOwn(row, column)) {
    // 报错里带上**这一行有哪些列**：探针写错列名 / 查询别名改过时，一眼看出差在哪。
    throw new TypeError(
      `[sqlite probe] 行上没有列 "${column}"（这一行有：${Object.keys(row).join(", ")}）`,
    );
  }
  return Reflect.get(row, column);
}

/**
 * 读一列文本。
 * @param row - `prepare(...).get()` / `all()[i]` 取到的行。
 * @param column - 列名。
 * @returns 该列的值（`string`）。
 * @throws 行上没有这一列，或值不是字符串。
 */
export function textOf(row: unknown, column: string): string {
  const value = cellOf(row, column);
  if (typeof value !== "string") {
    throw new TypeError(`[sqlite probe] 列 "${column}" 不是文本（读到 ${typeof value}）`);
  }
  return value;
}

/**
 * 读一列数字。
 * @param row - 行。
 * @param column - 列名。
 * @returns 该列的值（`number`）。
 * @throws 行上没有这一列，或值不是数字。
 */
export function numberOf(row: unknown, column: string): number {
  const value = cellOf(row, column);
  if (typeof value !== "number") {
    throw new TypeError(`[sqlite probe] 列 "${column}" 不是数字（读到 ${typeof value}）`);
  }
  return value;
}

/**
 * 读一列**可空**数字。
 * @param row - 行。
 * @param column - 列名。
 * @returns 该列的值（`number | null`）。
 * @throws 行上没有这一列，或值既不是数字也不是 null。
 */
export function numberOrNullOf(row: unknown, column: string): number | null {
  const value = cellOf(row, column);
  if (value === null) return null;
  if (typeof value !== "number") {
    throw new TypeError(`[sqlite probe] 列 "${column}" 既不是数字也不是 null（读到 ${typeof value}）`);
  }
  return value;
}

/**
 * 读一列字节。
 * @param row - 行。
 * @param column - 列名。
 * @returns 该列的值（`Uint8Array`）。
 * @throws 行上没有这一列，或值不是字节。
 */
export function blobOf(row: unknown, column: string): Uint8Array {
  const value = cellOf(row, column);
  if (!(value instanceof Uint8Array)) {
    throw new TypeError(`[sqlite probe] 列 "${column}" 不是字节（读到 ${typeof value}）`);
  }
  return value;
}
import { openSqliteHandle } from "@morlay/zephyr-rdb/testing";
import { DEFAULT_BUSY_TIMEOUT_MS, openRdbBackend } from "@morlay/session-rdb";
import type { JournalMode as QuestJournalMode } from "@morlay/session-rdb";


/**
 * 取一行里某一列的值（按列名判，缺列或类型不对就抛；见 {@link textOf} 的口径）。
 * @param row - `prepare(...).get()` / `all()[i]` 取到的行。
 * @param column - 列名。
 * @returns 该列的原始值（未收窄）。
 * @throws 行上没有这一列。
 */
export function columnOf(row: unknown, column: string): unknown {
  return cellOf(row, column);
}

/**
 * 查询结果的**行列表**：`node:sqlite` 的 `all()` 在类型面上是 `Record<string, SQLOutputValue>[]`，
 * 而用例要的是「一行一行按列名读」。这里只判「是数组」，行内部由 `textOf` / `numberOf` 逐列判。
 * @param rows - `prepare(...).all()` 的返回值。
 * @returns 同一个数组（按 `unknown[]` 看）。
 * @throws 它不是数组。
 */
export function rowsOf(rows: unknown): readonly unknown[] {
  if (!Array.isArray(rows)) throw new TypeError("[sqlite probe] all() 的返回值不是数组");
  return rows;
}
/**
 * 打开一份已初始化的 sqlite 库的同步句柄。
 * @param path - 库文件路径。
 * @param journalMode - 日志模式（默认 wal）。
 * @param busyTimeout - 忙等上限（默认与实现同一个常量）。
 * @returns 同步句柄（调用方负责 `close()`）。
 */
export async function openInitializedSqlite(
  path: string,
  journalMode: QuestJournalMode = "wal",
  busyTimeout = DEFAULT_BUSY_TIMEOUT_MS,
): Promise<DatabaseSync> {
  const backend = await openRdbBackend({ type: "sqlite", path, journalMode, busyTimeout });
  await backend.close();
  return openSqliteHandle(path, { journalMode, busyTimeout });
}
