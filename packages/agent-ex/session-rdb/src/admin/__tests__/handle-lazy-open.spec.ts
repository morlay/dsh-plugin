// 惰性 open：读句柄不再为"知道 cursor"整段读，坏日志的报错时机从 open 挪到第一次整段 `read()`。
import { rdbOf } from "../../__tests__/support/impl.ts";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SessionId, type SessionEvent } from "@morlay/dsh-session/contract";
import { SessionQuery } from "@morlay/dsh-session";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { meta, turnLog } from "@morlay/dsh-session/testing";
import { onTestFinished } from "vitest";
import { startHarness, type Harness } from "../../__tests__/support/host.ts";

async function start(): Promise<Harness> {
  const harness = await startHarness();
  onTestFinished(() => harness.dispose());
  return harness;
}

function longLog(): SessionEvent[] {
  return Array.from({ length: 10 }, (_, index) => turnLog(index * 6, index + 1)).flat();
}

async function seed(harness: Harness, id: string): Promise<void> {
  const persistence = rdbOf(harness.app);
  await persistence.createAndAppend(meta(id, "/work"), longLog());
}

// 事件行的读账（`handle.read` 的唯一取行入口）。
function countRows(harness: Harness): number[] {
  const persistence = rdbOf(harness.app);
  const counts: number[] = [];
  const reads = persistence.backend.reads;
  const original = reads.getEventRows.bind(reads);
  reads.getEventRows = async (id, from, to) => {
    const rows = await original(id, from, to);
    counts.push(rows.length);
    return rows;
  };
  // 窗口读走条件查询（`selectEventRows`）：两条都记，总数才是窗口路径的真实读量。
  const originalSelect = reads.selectEventRows.bind(reads);
  reads.selectEventRows = async (id, condition) => {
    const rows = await originalSelect(id, condition);
    counts.push(rows.length);
    return rows;
  };
  return counts;
}

function sql(harness: Harness, run: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(join(harness.root, "sessions", "sessions.sqlite"));
  try {
    run(db);
  } finally {
    db.close();
  }
}

describe("惰性 open", () => {
  test("open('read') 不读事件行；整段 read() 才读整段", async () => {
    const harness = await start();
    await seed(harness, "lazy-open");
    const persistence = rdbOf(harness.app);
    const rows = countRows(harness);

    const handle = await persistence.open(SessionId("lazy-open"), "read");
    try {
      expect(rows).toEqual([]);
      // 游标来自会话行的 head，不用读日志。
      await handle.read(59, 1);
      expect(rows).toEqual([1]);
      rows.length = 0;
      const whole = await handle.read();
      expect(whole.events).toHaveLength(60);
      expect(rows).toEqual([60]);
    } finally {
      await handle.close();
    }
  });

  test("坏日志：open 不抛，第一次整段 read() 抛（错误信息与原来一致）", async () => {
    const harness = await start();
    await seed(harness, "lazy-corrupt");
    // 抹掉 seq 30 的桥接行：提交区里出现断号。
    sql(harness, (db) => {
      db.prepare("DELETE FROM t_session_events WHERE f_session_id = ? AND f_sequence = 30").run(
        "lazy-corrupt",
      );
    });
    const persistence = rdbOf(harness.app);

    const handle = await persistence.open(SessionId("lazy-corrupt"), "read");
    try {
      await expect(handle.read()).rejects.toThrow(/seq gap in committed region/);
      // 范围读只做区间内的连续性检查，不受影响。
      await expect(handle.read(0, 5)).resolves.toBeDefined();
    } finally {
      await handle.close();
    }
  });

  test("窗口读路径的总行数 = 窗口大小（open 不再付整段的钱）", async () => {
    const harness = await start();
    await seed(harness, "lazy-window");
    const rows = countRows(harness);
    const query = harness.app.get(SessionQuery);

    using windowed = await query.observeSession(SessionId("lazy-window"), {
      projectionMode: "none",
      window: { fromSeq: 40, toSeq: 60 },
    });

    expect(windowed.events).toHaveLength(20);
    // open 0 行 + 窗口 20 行（旧行为是 open 60 + 窗口 20）。
    expect(rows.reduce((sum, count) => sum + count, 0)).toBe(20);
  });

  test("会话行没有 head 时退回旧行为：open 读整段", async () => {
    const harness = await start();
    await seed(harness, "lazy-no-head");
    sql(harness, (db) => {
      db.prepare("UPDATE t_sessions SET f_head_sequence = -5 WHERE f_session_id = ?").run(
        "lazy-no-head",
      );
    });
    const persistence = rdbOf(harness.app);
    const rows = countRows(harness);

    const handle = await persistence.open(SessionId("lazy-no-head"), "read");
    try {
      // 兜底路径：open 就把整段读了回来。
      expect(rows).toEqual([60]);
    } finally {
      await handle.close();
    }
  });
});