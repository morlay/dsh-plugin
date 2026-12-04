import { describe, expect, test } from "@morlay/zephyr/testing";
import { createDialect, createTableSql, defineTable, ensureSchema, openDatabase } from "@morlay/zephyr-rdb";

const blobs = defineTable({
  name: "t_blobs",
  columns: {
    f_id: { type: "serial", primaryKey: true },
    // 二进制列：SQLite 存 BLOB、PostgreSQL 存 BYTEA，读写都是 `Uint8Array`。
    f_bytes: { type: "blob", notNull: true },
    f_note: { type: "text", notNull: true },
  },
});

/**
 * 取一列字节值（`Uint8Array | undefined` → `Uint8Array`）。
 * @param value - 行里读出来的值。
 * @returns 同一份字节。
 * @throws 不是字节（列类型变了）。
 */
function bytesOf(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new TypeError("[spec] 这一列不是字节");
  return value;
}
describe("二进制列（blob）", () => {
  test("两方言的 DDL 各用自己的二进制类型", () => {
    expect(createTableSql(createDialect("sqlite"), blobs)).toContain('"f_bytes" BLOB NOT NULL');
    expect(createTableSql(createDialect("postgres"), blobs)).toContain('"f_bytes" BYTEA NOT NULL');
  });

  test("写入 Uint8Array、读回来逐字节相同（不经过 TEXT 编解码）", async () => {
    const database = await openDatabase({ dialect: "sqlite", path: ":memory:" });
    try {
      await ensureSchema(database, [blobs]);
      const table = database.table(blobs);
      const payload = Buffer.from('{"type":"x","seq":0}', "utf8");
      await table.insert({ f_bytes: payload, f_note: "utf8 字节" });

      const rows: Array<{ f_bytes: Uint8Array }> = [];
      for await (const row of table.select({ f_bytes: table.f_bytes })) rows.push(row);
      expect(rows).toHaveLength(1);
      const stored = rows[0]?.f_bytes;
      expect(stored).toBeInstanceOf(Uint8Array);
      expect(Buffer.from(bytesOf(stored)).toString("utf8")).toBe('{"type":"x","seq":0}');
    } finally {
      await database.close();
    }
  });
});
