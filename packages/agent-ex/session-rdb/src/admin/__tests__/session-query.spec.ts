// 从源包搬来的 `session-query.spec.ts`：用例、断言、参数表一律不动，只换 preamble 与 import。
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { SessionQuery } from "@morlay/dsh-session";
import { SessionQueryError } from "@morlay/dsh-session";
import { currentSurfaceEvents, traceEvent } from "@morlay/dsh-session";
import {
  SessionId,
  SessionSeq,
  type SessionEvent,
} from "@morlay/dsh-session/contract";
import { SessionPersistenceRdb, SessionQueryRdb, asRdbStore, type RdbConfig } from "@morlay/session-rdb";
import {
  mount as mountHarness,
  type MountedContext as Context,
  type RowEntry,
} from "../../__tests__/support/base.ts";
import { meta, oneTurnLog, titleEvent, turnLog, userMessage } from "@morlay/dsh-session/testing";
import { rdbOf } from "../../__tests__/support/impl.ts";
import { startHarness } from "../../__tests__/support/host.ts";

// 用例的可调项就是这一行的 sqlite 配置（`:memory:` + 那几个 knob）：按真类型传，别拼成无形状的记录。
type HarnessConfig = Extract<RdbConfig, { readonly type: "sqlite" }>;

async function harness(
  config: Partial<HarnessConfig> = {},
  services?: readonly RowEntry[],
): Promise<{ ctx: Context; dispose: () => Promise<void> }> {
  const { ctx, dispose } = await mountHarness({
    config: { type: "sqlite", path: ":memory:", ...config },
    ...(services === undefined ? {} : { services }),
  });
  return { ctx, dispose };
}

describe("session-rdb session query replacement", () => {
  test("serves ctx.sessionQuery from the rdb backend", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    expect(ctx.get("sessionQuery")).toBeInstanceOf(SessionQueryRdb);
  });

  test("冷会话观察缓存容量是这一行的配置（默认 1，改了就生效）", async () => {
    // 上游把这个容量藏在 session-query 自己的 config 里（默认 5），本仓库以前没接线：现在由 `session-rdb`
    // 行的 `preparedSessionCacheSize` 透传，默认 1——每个条目持一份完整日志，越小越不放大内存。
    const defaults = await harness();
    onTestFinished(() => defaults.dispose());
    expect(defaults.ctx.sessionQuery.preparedSessionCacheSize).toBe(1);

    const explicit = await harness({ preparedSessionCacheSize: 3 });
    onTestFinished(() => explicit.dispose());
    expect(explicit.ctx.sessionQuery.preparedSessionCacheSize).toBe(3);
  });

  test("keeps full-text search disabled without any derived index database", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    const query = ctx.sessionQuery;

    await expect(query.searchSessions({ query: "needle" })).rejects.toMatchObject({
      code: "SESSION_QUERY_SEARCH_DISABLED",
    });
    await expect(
      query.searchEvents({ sessionId: SessionId("missing"), query: "needle" }),
    ).rejects.toMatchObject({
      code: "SESSION_QUERY_SEARCH_DISABLED",
    });
  });

  test("lists live-preferred records through the shared base engine", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    const persistence = ctx.sessionPersistence;
    await persistence.createAndAppend(meta("persisted"), oneTurnLog());
    ctx.sessions.create(SessionId("live"), { meta: meta("live"), seed: oneTurnLog() });

    const records = await ctx.sessionQuery.listSessions();
    const byId = new Map(records.map((record) => [String(record.header.id), record]));
    expect([...byId.keys()].sort()).toEqual(["live", "persisted"]);
    expect(byId.get("live")).toMatchObject({ live: true, persisted: false });
    expect(byId.get("persisted")).toMatchObject({ live: false, persisted: true });
  });

  test("excludes archived sessions from the official list", async () => {
    // 归档集合是 workspace 域的**那一份状态**（页面上的归档动作写它）：本行读的是同一份
    // （`archivedSessionIds()` 读 `workspace` 域的 global），所以不注入 workspace 域。
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    const persistence = ctx.sessionPersistence;
    await persistence.createAndAppend(meta("kept"), oneTurnLog());
    await persistence.createAndAppend(meta("archived"), oneTurnLog());
    const repository = await asRdbStore(ctx.sessionPersistence).storageRepository();
    await repository.writeDomainGlobal("workspace", {
      initialized: true,
      workspaceIds: [],
      archivedSessionIds: ["archived"],
      pinnedSessionIds: [],
    });

    const ids = (await ctx.sessionQuery.listSessions()).map((record) => String(record.header.id));

    expect(ids).toEqual(["kept"]);
  });

  test("reads exact events and titles through the shared base engine", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    const persistence = ctx.sessionPersistence;
    await persistence.createAndAppend(meta("exact"), oneTurnLog());

    const events = await ctx.sessionQuery.listEvents(SessionId("exact"));
    expect(events.some((event) => event.type === "user/message")).toBe(true);
    const trace = await ctx.sessionQuery.traceSession(SessionId("exact"));
    expect(String(trace.target.header.id)).toBe("exact");
    expect(trace.complete).toBe(true);
  });
});

// ---- 按需读：标题 / 事件窗口 / readSurface 只读"要用的那几行"，不读整段日志的 f_data ----
//
// 判据两把尺：`load`（整段读的唯一入口）一次都不许调；事件行读只反序列化窗口 / 当前节点那几行。
// 轨迹是例外：它要目标**之后**的关系（`replacedBy` / `derivedEventSeqs`），所以留整段读，
// 判据改成"与整段折叠逐字段相等"。

// 读的账单：`load` 被调了几次 + 每次事件行读回了几行。
function countReads(persistence: SessionPersistenceRdb): { loads: number; rows: number[] } {
  const counts = { loads: 0, rows: [] as number[] };
  const originalLoad = persistence.load.bind(persistence);
  persistence.load = async (id, signal) => {
    counts.loads += 1;
    return await originalLoad(id, signal);
  };
  const reads = persistence.backend.reads;
  const originalSelect = reads.selectEventRows.bind(reads);
  reads.selectEventRows = async (id, condition) => {
    const rows = await originalSelect(id, condition);
    counts.rows.push(rows.length);
    return rows;
  };
  return counts;
}

// 一条 seq 连续的长日志：10 个闭合回合 × 6 条 = 60 条（`turnLog` 的形状）。
function longLog(): SessionEvent[] {
  return Array.from({ length: 10 }, (_, index) => turnLog(index * 6, index + 1)).flat();
}

describe("按需读与 fail loud：标题 / 事件窗口 / 表面节点化 / 轨迹保真", () => {
  test("readTitleSnapshot 只取最后一条 session/title 事件，不读整段日志", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    const persistence = ctx.sessionPersistence;
    // 60 条普通事件 + 两条标题事件：只有最后那一条进快照（`foldSessionTitle` 等价于 `findLast`）。
    await persistence.createAndAppend(meta("title-window"), [
      ...longLog(),
      titleEvent(60, "第一版", { messageSeqs: [1] }),
      titleEvent(61, "第二版", { messageSeqs: [4], source: "user" }),
    ]);
    const counts = countReads(ctx.sessionPersistence);

    const snapshot = await ctx.sessionQuery.readTitleSnapshot(SessionId("title-window"));

    // 整段日志一次都没读，事件行条件读也没有：只走了那条 limit 1 的读。
    expect(counts.loads).toBe(0);
    expect(counts.rows).toEqual([]);
    expect(String(snapshot.session.id)).toBe("title-window");
    // 快照语义与整段折叠同一份：messageSeqs / source / updatedAt 都取最后那条事件的坐标与载荷。
    expect(snapshot.title).toMatchObject({
      title: "第二版",
      source: { kind: "user" },
      eventSeq: 61,
      updatedAt: 61,
    });
    expect(snapshot.title?.messageSeqs).toEqual([4]);
  });

  test("readEvent 只反序列化目标前后窗口那几行，不读整段日志", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    const persistence = ctx.sessionPersistence;
    await persistence.createAndAppend(meta("window-rows"), longLog());
    const counts = countReads(ctx.sessionPersistence);

    const window = await ctx.sessionQuery.readEvent({
      sessionId: SessionId("window-rows"),
      seq: SessionSeq(40),
      before: 2,
      after: 2,
    });

    expect(counts.loads).toBe(0);
    // 一次条件读、反序列化 5 行（窗口大小），不是 60 行。
    expect(counts.rows).toEqual([5]);
    expect(window.startSeq).toBe(38);
    expect(window.endSeq).toBe(42);
    expect(window.events.map((event) => event.seq)).toEqual([38, 39, 40, 41, 42]);
    expect(window.target.seq).toBe(40);
  });

  test("traceEvent 留整段读：结果与整段折叠逐字段相等（含目标之后才有的关系）", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    const persistence = ctx.sessionPersistence;
    // 60 条普通事件 + 一条**更晚的 replace**（seq 60 盖住 seq 2）：`replacedBy` / `replacementChain` /
    // `derivedEventSeqs` 都只有读到目标**之后**才看得见，所以轨迹是"整段读换正确"。
    await persistence.createAndAppend(meta("trace-full"), [
      ...longLog(),
      {
        ...userMessage(60, "compact-user", "compressed"),
        surfaceOp: { op: "replace", startSeq: SessionSeq(2), endSeq: SessionSeq(2) },
        sourceEventSeqs: [SessionSeq(2)],
      },
    ]);
    const id = SessionId("trace-full");

    const trace = await ctx.sessionQuery.traceEvent({ sessionId: id, seq: SessionSeq(2) });

    const stored = await asRdbStore(ctx.sessionPersistence).load("trace-full");
    const expected = traceEvent(id, stored.events, SessionSeq(2));
    expect(trace.target).toEqual(expected.target);
    expect(trace.sourceEventSeqs).toEqual(expected.sourceEventSeqs);
    expect(trace.replacedEventSeqs).toEqual(expected.replacedEventSeqs);
    expect(trace.replacementChain).toEqual(expected.replacementChain);
    expect(trace.derivedEventSeqs).toEqual(expected.derivedEventSeqs);
    // 这三项只能从目标之后读到：前缀读会把它们读成空。
    expect(trace.replacedBy).toBe(60);
    expect(trace.replacementChain).toEqual([60]);
    expect(trace.derivedEventSeqs).toEqual([60]);
  });

  test("readSurface 只解码当前 surface 那几行：log-only 与被替换掉的行都不读 f_data", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    const persistence = ctx.sessionPersistence;
    // 两个回合 + 一条替换（seq 2 的用户消息换成 seq 12 的压缩版）：13 条事件里只有 4 条是当前节点。
    await persistence.createAndAppend(meta("surface-rows"), [
      ...turnLog(0, 1),
      ...turnLog(6, 2),
      {
        ...userMessage(12, "compact-user", "compressed"),
        surfaceOp: { op: "replace", startSeq: SessionSeq(2), endSeq: SessionSeq(2) },
        sourceEventSeqs: [SessionSeq(2)],
      },
    ]);
    const counts = countReads(ctx.sessionPersistence);
    const id = SessionId("surface-rows");

    const surface = await ctx.sessionQuery.readSurface(id);

    expect(counts.loads).toBe(0);
    // 只反序列化 4 条当前节点：其余 9 条（turn / step / 被盖住的 seq 2）的 f_data 一行都没读。
    expect(counts.rows).toEqual([4]);
    expect(surface.events.map((event) => event.seq)).toEqual([12, 3, 8, 9]);
    expect(surface.capturedThroughSeq).toBe(12);

    // 与整段折叠同一份结果（这里才读整段日志：判据要的是"查询行自己不读整段"）。
    const stored = await asRdbStore(ctx.sessionPersistence).load("surface-rows");
    expect(surface.events).toEqual(currentSurfaceEvents(id, stored.events));
  });

  test("坏 replace 行 fail loud：抛 SESSION_QUERY_INVALID_SURFACE，信息里带会话与 seq", async () => {
    const assembled = await startHarness();
    onTestFinished(() => assembled.dispose());
    const { app } = assembled;
    const persistence = rdbOf(app);
    await persistence.createAndAppend(meta("surface-broken"), longLog());

    // 把 seq 3 的 surface 操作改成一个指向不存在节点的 replace：读视图会把它"降级成 append"，
    // 查询行不读整段（拿不到那条降级的判据），所以这里必须 fail loud 而不是猜。
    const db = new DatabaseSync(join(app.dataDir ?? "", "sessions", "sessions.sqlite"));
    try {
      db.prepare(
        "UPDATE t_session_events SET f_surface_op = ? WHERE f_session_id = ? AND f_sequence = 3",
      ).run('{"op":"replace","startSeq":99,"endSeq":99}', "surface-broken");
    } finally {
      db.close();
    }

    const error: unknown = await app
      .get(SessionQuery)
      .readSurface(SessionId("surface-broken"))
      .catch((thrown: unknown) => thrown);

    // 错误面按实例判（`code` / `message` 都在 `Error` 上）：不声明一个形状再断言。
    expect(error instanceof SessionQueryError ? error.code : undefined).toBe(
      "SESSION_QUERY_INVALID_SURFACE",
    );
    expect(error instanceof Error ? error.message : String(error)).toContain("surface-broken");
    expect(error instanceof Error ? error.message : String(error)).toContain("seq 3");
  });

  test("旧代版本的行退回整段读 + 读视图转换：不按坐标折", async () => {
    const assembled = await startHarness();
    onTestFinished(() => assembled.dispose());
    const { app } = assembled;
    const persistence = rdbOf(app);
    await persistence.createAndAppend(meta("surface-legacy"), longLog());

    // 版本号落后一格即"旧代"：那条路要走 `convertLegacyRows` / `adoptLegacyRows`，只能整段读。
    const db = new DatabaseSync(join(app.dataDir ?? "", "sessions", "sessions.sqlite"));
    try {
      db.prepare("UPDATE t_sessions SET f_version = f_version - 1 WHERE f_session_id = ?").run(
        "surface-legacy",
      );
    } finally {
      db.close();
    }

    const counts = countReads(rdbOf(app));
    const surface = await app.get(SessionQuery).readSurface(SessionId("surface-legacy"));

    expect(counts.loads).toBe(1);
    expect(surface.events.length).toBeGreaterThan(0);
  });
});
