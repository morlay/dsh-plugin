import { describe, expect, storedEventOf, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { SessionId, SessionSeq, type SessionEvent } from "@morlay/dsh-session/contract";
import { SessionTurnOutline } from "@morlay/dsh-session";
import { SessionProjectionCacheRdb } from "@morlay/session-rdb";
import { meta, oneTurnLog } from "@morlay/dsh-session/testing";
import {
  createCtx,
  mountOnto,
  type MountedContext as Context,
} from "../../__tests__/support/base.ts";
import { recordView } from "../../data/record.ts";
import { implOf } from "../../__tests__/support/impl.ts";
import { sessionListMetadataDefinition } from "../../server/list-metadata.projection.ts";
import { numberOf, textOf } from "../../__tests__/support/sqlite.ts";

function threeTurnLog(): SessionEvent[] {
  const events: SessionEvent[] = [];
  // 造的是**盘上形状**的事件（`f_data` 那份 JSON）：走读路径同一个守卫（`storedEventOf`），
  // 而不是把对象硬转成 `SessionEvent`——这份日志里有故意缺字段的行。
  const push = (type: string, data: unknown, extra?: Record<string, unknown>): void => {
    events.push(
      storedEventOf({
        type,
        seq: SessionSeq(events.length),
        time: events.length + 1,
        data,
        ...extra,
      }),
    );
  };
  for (let turn = 1; turn <= 3; turn += 1) {
    push("turn/start", { turn });
    push("step/start", { turn, step: 1 });
    push(
      "user/message",
      {
        id: `u${String(turn)}`,
        role: "user",
        content: [{ type: "text", text: `turn ${String(turn)} input` }],
        source: { kind: "user" },
      },
      { surfaceOp: "append" },
    );
    push(
      "assistant/message",
      {
        turn,
        step: 1,
        message: {
          id: `a${String(turn)}`,
          role: "assistant",
          content: [{ type: "text", text: `answer ${String(turn)}` }],
          source: { kind: "model", provider: "mock", model: "mock" },
        },
        stream: [],
      },
      { surfaceOp: "append" },
    );
    push("step/end", { turn, step: 1 });
    push("turn/end", { turn, reason: { kind: "completed" } });
  }
  return events;
}

interface Harness {
  ctx: Context;

  dbPath?: string;
  // 用例读的是**实现**（`write` / `cachedSnapshot` / `coldSnapshot` 都在类上）：直接按类声明，
  // 不另抄一份窄形状（抄一份就得多一次断言，而且两者会各自漂）。
  cache: SessionProjectionCacheRdb;
  dispose: () => Promise<void>;
}

async function waitFor<T>(read: () => T | undefined, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline)
      throw new Error("timed out waiting for the projection cache service");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function harness(root?: string): Promise<Harness> {
  const dir = root ?? (await mkdtemp(join(tmpdir(), "projection-cache-")));
  if (root === undefined) onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const ctx = createCtx();
  await ctx.plugin(SessionTurnOutline);
  const dbPath = join(dir, "sessions.sqlite");
  const fiber = await mountOnto(ctx, {
    config: {
      type: "sqlite",
      path: dbPath,
    },
  });

  const cache = await waitFor(() => {
    const service = ctx.get("sessionProjectionCache");
    return service === undefined ? undefined : implOf(SessionProjectionCacheRdb, service, "sessionProjectionCache");
  });
  return {
    // 装配点返回的那份 ctx：服务的类型面在装配之后才成立。
    ctx: fiber.ctx,
    dbPath,
    cache,
    dispose: () => fiber.dispose(),
  };
}

function cachedTurns(assembled: Harness, id: string): number[] | undefined {
  const live = assembled.ctx.sessions.get(SessionId(id));
  const header = live?.header ?? meta(id);
  const outline = assembled.cache.cachedSnapshot(header)?.values["turnOutline"];
  return Array.isArray(outline)
    ? outline.map((entry) => numberOf(entry, "turn"))
    : undefined;
}

describe("投影检查点增量写回", () => {
  test("只 upsert 变化的行、删掉消失的行，未变化的行原样不动", async () => {
    const { ctx, dbPath, dispose } = await harness();
    try {
      const storage = ctx.sessionPersistence.backend.storage;

      // 检查点行经外键挂在会话行上，先让会话存在。
      const handle = await ctx.sessionPersistence.create(meta("s1"));
      await handle.append(oneTurnLog());
      await handle.close();

      await storage.putProjcache("s1", {
        alpha: { ver: 1, seq: SessionSeq(1), val: "a1" },
        beta: { ver: 1, seq: SessionSeq(2), val: "b1" },
        gamma: { ver: 1, seq: SessionSeq(3), val: "g1" },
      });

      // 行身份用 `f_id`（`INTEGER PRIMARY KEY`，就是这一表的 rowid 别名）：原来查的是裸 `rowid`，
      // 驱动把这列报成声明名 `f_id`，于是取到 `undefined` —— 「rowid 不变」成了 `undefined === undefined`，
      // 断言其实一直没查东西。
      const snapshot = (): Array<{ fId: number; fKey: string; fSeq: number; fVal: string }> => {
        const db = new DatabaseSync(dbPath!);
        try {
          // 逐格按列名读（缺列 / 类型不对就抛带列名的错）：不声明一个行形状再断言。
          return db
            .prepare(
              "SELECT f_id, f_key, f_seq, f_val FROM t_session_projcache_row WHERE f_session_id = ? ORDER BY f_key",
            )
            .all("s1")
            .map((row) => ({
              fId: numberOf(row, "f_id"),
              fKey: textOf(row, "f_key"),
              fSeq: numberOf(row, "f_seq"),
              fVal: textOf(row, "f_val"),
            }));
        } finally {
          db.close();
        }
      };

      const before = snapshot();
      await storage.patchProjcache("s1", { beta: { ver: 1, seq: SessionSeq(9), val: "b2" } }, [
        "gamma",
      ]);
      const after = snapshot();

      // alpha 没变：一行都不该被碰（行身份与值都不动）
      expect(after.find((row) => row.fKey === "alpha")).toEqual(
        before.find((row) => row.fKey === "alpha"),
      );
      // beta 变了：内容改写到位。
      // **行身份会变**：`patchProjcache` 是「先删这些 key 的行、再插入变化行」（它自己的注释就这么写），
      // 所以「原地更新（rowid 不变）」这句从来说不成立——原来那条断言两边都取到 `undefined`，
      // `undefined === undefined` 一直静默通过；换成按列名读之后才露出来。判据落在下面那条：
      // 只有被碰过的行换身份，没碰的和原来逐字段相同。
      expect(after.find((row) => row.fKey === "beta")).toMatchObject({ fSeq: 9, fVal: '"b2"' });
      expect(after.filter((row) => row.fKey !== "alpha")).not.toEqual(
        before.filter((row) => row.fKey !== "alpha"),
      );
      // gamma 消失
      expect(after.some((row) => row.fKey === "gamma")).toBe(false);
    } finally {
      await dispose();
    }
  });
});

describe("session-rdb projection cache 写回时机", () => {
  const rowsOf = (dbPath: string, id: string): string => {
    const db = new DatabaseSync(dbPath);
    try {
      const rows = db
        .prepare("select f_key, f_seq, f_val from t_session_projcache_row where f_session_id = ?")
        .all(id);
      return rows
        .map((row) => `${textOf(row, "f_key")}@${String(numberOf(row, "f_seq"))}=${textOf(row, "f_val")}`)
        .sort()
        .join("|");
    } finally {
      db.close();
    }
  };

  test("投影没有变化时不写库；有变化才有写回（不按事件条数攒批）", async () => {
    const { ctx, dbPath, dispose } = await harness();
    try {
      const id = SessionId("no-change");
      ctx.sessions.create(id, { meta: meta("no-change"), seed: threeTurnLog() });
      const live = ctx.sessions.get(id)!;
      await ctx.sessions.flush(live);
      live.append("turn/start", { turn: 4 });

      const settled = await waitFor(() => {
        const rows = rowsOf(dbPath!, "no-change");
        return rows.length > 0 ? rows : undefined;
      });

      // 一条不进任何已注册投影的事件：不该产生写回。
      live.append("request/header", {
        header: { config: { provider: "mock", model: "mock" } },
        reason: "initial",
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(rowsOf(dbPath!, "no-change")).toBe(settled);
    } finally {
      await dispose();
    }
  });
});

describe("session-rdb projection cache replacement", () => {
  test("header-only 读接受 ReadonlySet 形态的 keys（会话列表用它取标题）", async () => {
    // 上游 `session/list` 传给缓存的是 `sessionProjections.summaryKeys()`——一个 `ReadonlySet`。这里之前只按
    // 数组写了 `keys.includes()`，Set 上直接抛 TypeError；list 把那一行整列投影吞掉，侧边栏标题全变"未命名"。
    const { ctx, cache, dispose } = await harness();
    try {
      const id = SessionId("set-keys");
      ctx.sessions.create(id, { meta: meta("set-keys") });
      const live = ctx.sessions.get(id)!;
      // 显式改名：没有引用任何 `user/message`（`messageSeqs` 空表，类型就是契约上的 `SessionSeq[]`）。
      const titleMessageSeqs: SessionSeq[] = [];
      const titleEvent = {
        title: "有标题的会话",
        messageSeqs: titleMessageSeqs,
        source: { kind: "fallback" as const },
      };
      live.append(
        "session/title",
        titleEvent,
      );
      await ctx.sessions.flush(live);
      // 标题随写路径一起刷新进镜像（不再有同步直读）。
      await cache.write(live);

      // 不带 title 的选择：不抛，也不补标题。
      const withoutTitle = cache.cachedSnapshot(live.header, new Set(["todos"] as const));
      expect(withoutTitle?.values["title"]).toBeUndefined();

      // 带 title 的选择：从 `t_sessions.f_title` 兜底读出标题。
      const withTitle = cache.cachedSnapshot(live.header, new Set(["title"] as const));
      expect(withTitle?.values["title"]).toBe("有标题的会话");
    } finally {
      await dispose();
    }
  });

  test("checkpoints a newly created session without an explicit write", async () => {
    const { ctx, cache, dispose } = await harness();
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const id = SessionId("created");

      ctx.sessions.create(id, {
        meta: meta("created"),
        seed: [
          storedEventOf({
            type: "permission/preset",
            seq: SessionSeq(0),
            time: 1,
            data: { preset: "workspace-write" },
          }),
        ],
      });
      const live = ctx.sessions.get(id)!;
      const snapshot = await waitFor(() => cache.cachedSnapshot(live.header));
      expect(snapshot.values).toHaveProperty("turnOutline");
    } finally {
      await dispose();
    }
  });

  test("advances the checkpoint on turn/end without an explicit write", async () => {
    const { ctx, cache, dispose } = await harness();
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const id = SessionId("turn-end");

      ctx.sessions.create(id, { meta: meta("turn-end"), seed: threeTurnLog().slice(0, 6) });
      const turns = await waitFor(() => {
        const value = cachedTurns({ ctx, cache, dispose }, "turn-end");
        return value !== undefined && value.length > 0 ? value : undefined;
      });
      expect(turns).toEqual([1]);
    } finally {
      await dispose();
    }
  });

  test("keeps the host list blank flag correct for a newly created session", async () => {
    const { ctx, cache, dispose } = await harness();
    try {
      // 注册的是**本包那份真定义**（`server/list-metadata.projection.ts` 的同一个对象），
      // 不是在这里另抄一份 stand-in：抄一份就得多一次断言，而且两边会各自漂。
      await ctx.sessionProjections.register(sessionListMetadataDefinition);
      await new Promise((resolve) => setTimeout(resolve, 20));

      const id = SessionId("blank");
      const live = ctx.sessions.create(id, {
        meta: meta("blank"),
        seed: [
          storedEventOf({
            type: "permission/preset",
            seq: SessionSeq(0),
            time: 1,
            data: { preset: "workspace-write" },
          }),
        ],
      });

      const blankOf = (): boolean => {
        const snapshot = cache.cachedSnapshot(live.header);
        const metadata = recordView(snapshot?.values["sessionListMetadata"]);
        return metadata?.["blank"] === true;
      };
      await waitFor(() => cache.cachedSnapshot(live.header)?.values["sessionListMetadata"]);
      expect(blankOf()).toBe(true);

      live.append("turn/start", { turn: 1 });
      live.append("turn/end", { turn: 1, reason: { kind: "completed" } });
      await waitFor(() => (blankOf() ? undefined : true));
      expect(blankOf()).toBe(false);
    } finally {
      await dispose();
    }
  });

  test("serves the title column when the checkpoint rows carry no title", async () => {
    const { ctx, cache, dispose } = await harness();
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const id = SessionId("titled");

      ctx.sessions.create(id, {
        meta: meta("titled"),
        seed: [
          ...threeTurnLog(),
          storedEventOf({
            type: "session/title",
            seq: SessionSeq(18),
            time: 19,
            data: { title: "直取标题", messageSeqs: [], source: "auto" },
          }),
        ],
      });
      const live = ctx.sessions.get(id)!;
      await ctx.sessions.flush(live);
      await waitFor(() => cache.cachedSnapshot(live.header));

      const withTitle = cache.cachedSnapshot(live.header, ["title"]);
      expect(withTitle?.values["title"]).toBe("直取标题");

      const withoutTitle = cache.cachedSnapshot(live.header, ["turnOutline"]);
      expect(withoutTitle?.values["title"]).toBeUndefined();
    } finally {
      await dispose();
    }
  });

  test("prunes stale snapshots whose watermark predates the stored log", async () => {
    const root = await mkdtemp(join(tmpdir(), "projection-cache-stale-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const staleCount = (dbPath: string): number => {
      const db = new DatabaseSync(dbPath);
      try {
        return numberOf(
          db.prepare("SELECT COUNT(*) AS c FROM t_session_projcache_row").get(),
          "c",
        );
      } finally {
        db.close();
      }
    };

    const first = await harness(root);
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const id = SessionId("stale");
      first.ctx.sessions.create(id, { meta: meta("stale"), seed: threeTurnLog() });
      const live = first.ctx.sessions.get(id)!;
      await first.ctx.sessions.flush(live);
      await waitFor(() => first.cache.cachedSnapshot(live.header));
      expect(staleCount(first.dbPath!)).toBeGreaterThan(0);

      const db = new DatabaseSync(first.dbPath!);
      try {
        db.exec("UPDATE t_session_projcache_row SET f_seq = -1");
      } finally {
        db.close();
      }
    } finally {
      await first.dispose();
    }

    const second = await harness(root);
    try {
      await waitFor(() => (staleCount(second.dbPath!) === 0 ? true : undefined));
      expect(second.cache.cachedSnapshot(meta("stale"))).toBeUndefined();
    } finally {
      await second.dispose();
    }
  });

  test("serves checkpoints written by the live write path", async () => {
    const { ctx, cache, dispose } = await harness();
    try {
      const id = SessionId("live");
      ctx.sessions.create(id, { meta: meta("live"), seed: threeTurnLog() });
      const live = ctx.sessions.get(id)!;
      await ctx.sessions.flush(live);
      await cache.write(live);
      expect(cachedTurns({ ctx, cache, dispose }, "live")).toEqual([1, 2, 3]);
    } finally {
      await dispose();
    }
  });

  test("读镜像而不是回库（删掉介质里的行，快照不变）", async () => {
    const { ctx, cache, dbPath, dispose } = await harness();
    try {
      const id = SessionId("live");
      ctx.sessions.create(id, { meta: meta("live"), seed: threeTurnLog() });
      const live = ctx.sessions.get(id)!;
      await ctx.sessions.flush(live);
      await cache.write(live);
      expect(cachedTurns({ ctx, cache, dispose }, "live")).toEqual([1, 2, 3]);

      const db = new DatabaseSync(dbPath!);
      try {
        const row = db
          .prepare(
            "SELECT f_key, f_ver, f_seq, f_val FROM t_session_projcache_row " +
              "WHERE f_session_id = 'live' AND f_key = 'turnOutline'",
          )
          .get();
        // 这一行先读出来（逐格判），删掉再原样写回：证明「快照不读介质」。
        const key = textOf(row, "f_key");
        const ver = numberOf(row, "f_ver");
        const seq = numberOf(row, "f_seq");
        const val = textOf(row, "f_val");
        db.prepare(
          "DELETE FROM t_session_projcache_row WHERE f_session_id = 'live' AND f_key = 'turnOutline'",
        ).run();
        // 不再有同步直读：快照只读进程内镜像，删介质里的行不会影响它。
        expect(cachedTurns({ ctx, cache, dispose }, "live")).toEqual([1, 2, 3]);
        db.prepare(
          "INSERT INTO t_session_projcache_row (f_session_id, f_key, f_ver, f_seq, f_val) VALUES (?, ?, ?, ?, ?)",
        ).run("live", key, ver, seq, val);
      } finally {
        db.close();
      }
      expect(cachedTurns({ ctx, cache, dispose }, "live")).toEqual([1, 2, 3]);
    } finally {
      await dispose();
    }
  });
});
