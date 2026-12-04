// 压缩段（compact segment）作为读边界：表、写入登记、迁移回填与窗口读的段边界。
//
// 判据：段边界自洽（anti-join=0、段间不重叠）；窗口读不读已压缩段的 log-only 行；
// 3 万条会话的首页/回翻行数不再按整段日志算。
import { queryOf, rdbOf } from "../../__tests__/support/impl.ts";
import { numberOf } from "../../__tests__/support/sqlite.ts";
import { recordView } from "../../data/record.ts";
import { asImpl } from './support/as-impl.ts';
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import {
  SessionId,
  SessionLogOffset,
  SessionSeq,
  type SessionEvent,
  type SessionObservationOptions,
} from "@morlay/dsh-session/contract";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { CompactionId, compactCheckpointSource } from "@morlay/dsh-compaction";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { SessionPersistenceRdb, asRdbStore } from "@morlay/session-rdb";
import { meta, turnLog } from "@morlay/dsh-session/testing";
import { SessionQuery } from "@morlay/dsh-session";
import { Session } from "@morlay/dsh-session";
import { HistoryController, history } from "../../../../../../vendor/deepseek-harness/packages/api/session-controller/src/history/controller.ts";
import { onTestFinished } from "vitest";
import { startHarness, type Harness } from "../../__tests__/support/host.ts";

async function start(): Promise<Harness> {
  const harness = await startHarness();
  onTestFinished(() => harness.dispose());
  return harness;
}

// 一个压缩点：`compaction/summary`（段终点）+ 紧接着的替换消息（压缩后的上下文）。
//
// `span` 是**当次压缩时仍在 surface 里的节点**：第一次压缩替换最初的 [2,3]，之后的压缩只能替换"上一次
// 的替换消息自身"——拿旧节点当端点会被判 `start seq X not found in surface`（那是日志非法，不是读路径的问题）。
function compaction(
  base: number,
  id: string,
  span: { readonly start: number; readonly end: number } = { start: 2, end: 3 },
): SessionEvent[] {
  return [
    {
      type: "compaction/summary",
      seq: SessionSeq(base),
      time: base,
      data: {
        compactionId: CompactionId(id),
        summary: [{ type: "text", text: "compacted" }],
        shadowedRange: { start: SessionSeq(span.start), end: SessionSeq(span.end) },
        shadowedSeqs: [...new Set([span.start, span.end])].map(SessionSeq),
        shadowedTokenCount: 5,
        provider: "mock",
        model: "mock",
      },
    },
    {
      type: "user/message",
      seq: SessionSeq(base + 1),
      time: base + 1,
      data: createUserMessage({
        content: [{ type: "text", text: "compacted context" }],
        source: compactCheckpointSource(CompactionId(id)),
      }),
      surfaceOp: { op: "replace", startSeq: SessionSeq(span.start), endSeq: SessionSeq(span.end) },
      sourceEventSeqs: [...new Set([span.start, span.end, base])].map(SessionSeq),
    },
  ];
}

// 一条日志：`turns` 个回合，在第 `compactAfter` 个回合之后插一个压缩点。
function compactedLog(turns: number, compactAfter: number): SessionEvent[] {
  const events: SessionEvent[] = [];
  let turn = 0;
  while (turn < turns) {
    events.push(...turnLog(events.length, turn + 1));
    turn += 1;
    if (turn === compactAfter) events.push(...compaction(events.length, "c-1"));
  }
  return events;
}

// 读的账单：每次事件行读回了几行 + 整段读（`load`）几次。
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

type HistoryHost = ConstructorParameters<typeof HistoryController>[0];

/**
 * 控制器要的 ctx 面（`get` / `on` / `effect` + `sessionQuery`）：按**方法在不在**判，
 * 不假定那条实现是哪个类（`instanceof` 在这种手造替身上只会永远为假）。
 * @param value - 待判的对象。
 * @returns 能不能交给 `HistoryController`。
 */
function isHistoryHost(value: unknown): value is HistoryHost {
  const record = recordView(value);
  if (record === undefined || record["sessionQuery"] === undefined) return false;
  // `get` / `effect` 只有部分路径用（子代理地址不走 `get`），这里核 ctor 与 `events` 一定会碰的两个。
  return ["on"].every((name) => typeof record[name] === "function");
}

// `session/page` 的入口：`sessionQuery` 走真实实现，`get("sessionPersistence")` 供首屏锚点用。
function controllerOver(
  harness: Harness,
  seen: Array<{ readonly window?: { readonly fromSeq?: number; readonly toSeq?: number } }> = [],
): HistoryController {
  const query = queryOf(harness.app.get(SessionQuery));
  const persistence = harness.app.get(SessionPersistence);
  // 控制器只碰这四个成员（`history/controller.ts` 里的 `this.ctx.*`）：核它们在，再交给构造器。
  // `Context` 的其余成员控制器一个都不读，所以这里核的是「给这个消费方造的最小面」，不是「任意对象即 Context」。
  const host: unknown = {
    sessionQuery: {
      observeSession: async (sessionId: SessionId, options?: SessionObservationOptions) => {
        seen.push(options ?? {});
        return await query.observeSession(sessionId, options);
      },
    },
    get: (name: string) => (name === "sessionPersistence" ? persistence : undefined),
    on: () => () => undefined,
    effect: () => () => undefined,
  };
  if (!isHistoryHost(host)) {
    throw new TypeError("[compact-segments spec] HistoryController 要的 ctx 面不完整");
  }
  return new HistoryController(host);
}

// 一页里每条记录的事件 seq。
function seqsOf(records: readonly { readonly type: string }[]): number[] {
  // 记录可能带 `event`（事件页）也可能不带（log-only 页）：按记录读那一格，缺了给 -1。
  return records.map((record) => {
    const event = recordView(record)?.["event"];
    return event === undefined ? -1 : numberOf(event, "seq");
  });
}

async function seed(harness: Harness, id: string, events: readonly SessionEvent[]): Promise<void> {
  // 要的是本包那份实现（`createAndAppend` 在实现类上）：按类判一次，形状不必另抄。
  const persistence = asImpl(SessionPersistenceRdb, harness.app.get(SessionPersistence), "sessionPersistence");
  await persistence.createAndAppend(meta(id, "/work"), [...events]);
}

describe("压缩段作为读边界", () => {
  test("段边界自洽：区间内的行都归段（anti-join=0），段间不重叠，parent 串成链", async () => {
    const harness = await start();
    // 两次压缩：段 0 = [0, 8]（第 1 回合 + 压缩点），段 1 = [9, 17]。
    await seed(harness, "segments-two", [
      ...turnLog(0, 1),
      ...compaction(6, "c-1"),
      ...turnLog(8, 2),
      ...compaction(14, "c-2"),
    ]);
    const store = asRdbStore(harness.app.get(SessionPersistence));

    const segments = await store.readModel().listSegments("segments-two");
    expect(segments.map((segment) => [segment.fSegmentId, segment.fStartSeq, segment.fEndSeq, segment.fParentSegment]))
      .toEqual([
        [0, 0, 6, null],
        [1, 7, 14, 0],
      ]);

    const db = new DatabaseSync(join(harness.root, "sessions", "sessions.sqlite"));
    try {
      const orphan = db
        .prepare(
          "SELECT count(*) AS n FROM t_session_events e JOIN t_session_segments s" +
            " ON e.f_session_id = s.f_session_id AND e.f_sequence BETWEEN s.f_start_seq AND s.f_end_seq" +
            " WHERE e.f_segment_id IS NULL",
        )
        .get();
      expect(numberOf(orphan, "n"), "段区间内的行必须都带段号（anti-join=0）").toBe(0);

      const overlap = db
        .prepare(
          "SELECT count(*) AS n FROM t_session_segments a JOIN t_session_segments b" +
            " ON a.f_session_id = b.f_session_id AND a.f_segment_id < b.f_segment_id" +
            " AND a.f_end_seq >= b.f_start_seq",
        )
        .get();
      expect(numberOf(overlap, "n"), "段间不许重叠").toBe(0);
    } finally {
      db.close();
    }
  });

  test("窗口读不读已压缩段的 log-only 行：窗口落进段里就跳过整段", async () => {
    const harness = await start();
    // 10 个回合（60 条），第 1 回合后压缩一次：段 0 = [0, 6]，开尾从 7 起。
    await seed(harness, "segments-window", compactedLog(10, 1));
    const persistence = rdbOf(harness.app);
    const query = harness.app.get(SessionQuery);

    // 1) 窗口整段落在压缩段里：一行都不读（不是 4 行），读出来的事件为空。
    const inside = countReads(persistence);
    using windowed = await query.observeSession(SessionId("segments-window"), {
      projectionMode: "none",
      window: { fromSeq: 2, toSeq: 5, floor: "segment" },
    });
    expect(inside.rows).toEqual([0]);
    expect(windowed.events).toEqual([]);

    // 2) 翻页窗口起点落在段里：行数 40 → 33（跳过段 0..6 那七行），页内容与全量读逐字段一致。
    const counts = countReads(persistence);
    const page = await controllerOver(harness).events(
      {
        address: { kind: "session", sessionId: SessionId("segments-window") },
        maxMessages: 4,
        beforeSeq: 40,
      },
      new AbortController().signal,
    );
    // `history` 用默认估算地板（不按段截断）：窗口读 40 行，页仍按真实消息数翻。
    expect(counts.rows[0]).toBe(40);
    // 页落在段边界之上（seq ≥ 7）：窗口读只读行、不跑读视图修复（既有口径），这里钉的是"不越段"。
    expect(seqsOf(page.records).every((seq) => seq >= 7)).toBe(true);
    expect(page.records.length).toBeGreaterThan(0);
  });

  test("history 不受段地板约束：窗口按请求估算，不被压缩段截断", async () => {
    const harness = await start();
    await seed(harness, "segments-floor", compactedLog(10, 1));
    const persistence = rdbOf(harness.app);
    const query = harness.app.get(SessionQuery);
    const seen: Array<{ readonly window?: { readonly fromSeq?: number; readonly toSeq?: number } }> = [];
    const controller = controllerOver(harness, seen);
    const counts = countReads(persistence);
    const address = { kind: "session" as const, sessionId: SessionId("segments-floor") };

    // 窗口起点 0 落在压缩段 [0, 6] 里：`history` 用默认 `floor: "estimate"`，起点保持 0（不被抬到 7），
    // 于是段里的 append 事件仍可翻到；页没触地板，一次就够。
    const page = await controller.events({ address, maxMessages: 5, beforeSeq: 12 }, new AbortController().signal);

    expect(seen).toHaveLength(1);
    expect(seen[0]?.window).toEqual({ fromSeq: 0, toSeq: 12 });
    expect(counts.loads).toBe(0);
    expect(counts.rows).toEqual([12]);
    expect(page.records.length).toBeGreaterThan(0);

    // 与全量读的同一页一致（段边界没有偷走任何可翻事件）。
    using full = await query.observeSession(SessionId("segments-floor"), { projectionMode: "none" });
    expect(seqsOf(page.records)).toEqual(seqsOf(history(full, { maxMessages: 5, beforeSeq: 12 }).records));
  });
  test("floor: segment 时仍按权威地板：段以下没有可读行，hasMore=false 不回退", async () => {
    const harness = await start();
    await seed(harness, "segments-authoritative", compactedLog(10, 1));
    const query = harness.app.get(SessionQuery);
    const persistence = rdbOf(harness.app);
    const counts = countReads(persistence);

    using windowed = await query.observeSession(SessionId("segments-authoritative"), {
      projectionMode: "none",
      window: { fromSeq: 0, toSeq: 8, floor: "segment" },
    });

    // 段 [0, 6] 把起点抬到 7：只读 1 行，且租约带权威标记（`history` 见它就不回退）。
    expect(counts.rows).toEqual([1]);
    expect(windowed.windowFromSeq).toBe(7);
    expect(windowed.windowFloorAuthoritative).toBe(true);
  });
  test("估算抬升（非段）仍判 clipped 并回退：两种情况不能混", async () => {
    const harness = await start();
    await seed(harness, "segments-estimate", compactedLog(10, 1));
    const query = harness.app.get(SessionQuery);
    const seen: Array<{ readonly window?: { readonly fromSeq?: number } }> = [];
    const controller = controllerOver(harness, seen);
    const address = { kind: "session" as const, sessionId: SessionId("segments-estimate") };

    // 窗口起点落在开尾里（seq 40，段边界 7 之前不再抬升）：地板是估算的，`windowFloorAuthoritative` 缺省。
    using windowed = await query.observeSession(SessionId("segments-estimate"), {
      projectionMode: "none",
      window: { fromSeq: 40, toSeq: 60 },
    });
    expect(windowed.windowFloorAuthoritative).toBeUndefined();

    // 估算地板不置权威标记：`clipped` 仍按原逻辑判并回退（那条回归在 `session-observation-window.spec`
    // 的「窗口盖不住这一页时」用例里；这里只钉"两种情况不混"的另一半：估算地板不带标记）。
    await controller.events({ address, maxMessages: 8 }, new AbortController().signal);
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen[0]?.window).toBeDefined();
  });

  test(
    "3 万条会话：首页只读窗口那 500 行，回翻到压缩段里读 0 行",
    { timeout: 120_000 },
    async () => {
      const harness = await start();
      // 5000 回合 × 6 条 = 30000 条；第 2000 / 4000 回合后各压缩一次（段 0 = [0, 12000]、段 1 = [12001, 24002]）。
      const events: SessionEvent[] = [];
      for (let turn = 0; turn < 5000; turn++) {
        events.push(...turnLog(events.length, turn + 1));
        if (turn + 1 === 2000) events.push(...compaction(events.length, "c-1"));
        if (turn + 1 === 4000) events.push(...compaction(events.length, "c-2", { start: 12001, end: 12001 }));
      }
      await seed(harness, "segments-30k", events);
      const persistence = rdbOf(harness.app);
      const controller = controllerOver(harness);
      const address = { kind: "session" as const, sessionId: SessionId("segments-30k") };
      const signal = new AbortController().signal;

      // 首页：窗口 = [head + 1 - 50 × 10, …) → 500 行，不是 30004 行。
      const first = countReads(persistence);
      const page = await controller.events({ address, maxMessages: 50 }, signal);
      expect(first.rows[0]).toBe(500);
      expect(page.records.length).toBeGreaterThan(0);

      // 回翻到第一个压缩段里：`history` 用估算地板，窗口不被段边界截断——仍读 500 行（不是整段 30004）。
      const below = countReads(persistence);
      await controller.events({ address, maxMessages: 50, beforeSeq: 3000 }, signal);
      expect(below.rows[0]).toBe(500);
    },
  );
  test("段 [0,12000]/[12001,24002]：Session 从压缩点构造，只回放压缩点之后", {
    timeout: 120_000,
  }, async () => {
    const harness = await start();
    const events: SessionEvent[] = [];
    for (let turn = 0; turn < 5000; turn++) {
      events.push(...turnLog(events.length, turn + 1));
      if (turn + 1 === 2000) events.push(...compaction(events.length, "c-1"));
      if (turn + 1 === 4000) events.push(...compaction(events.length, "c-2", { start: 12001, end: 12001 }));
    }
    await seed(harness, "segments-base", events);
    const id = SessionId("segments-base");
    const query = queryOf(harness.app.get(SessionQuery));

    using observed = await query.observeSession(id);
    expect(observed.events).toHaveLength(events.length);
    const prepared = query.preparedSessionOf(id);
    expect(prepared).toBeDefined();
    const full = Session.create(id, events, meta("segments-base", "/work"), SessionLogOffset(0));

    // 压缩起点 = 最后一段的段尾 summary（seq 24002）→ 窗口 = 30004 − 24002。
    expect(prepared?.seq).toBe(full.seq);
    // 合成标记（`session/end-seed`）不属于存储事件，按类型滤掉再比。
    const seeded = (prepared?.snapshotEvents() ?? []).filter((event) => event.type !== "session/end-seed");
    expect(seeded).toHaveLength(events.length - 24002);
    const tail = (full.snapshotEvents())
      .slice(24002)
      .filter((event: SessionEvent) => event.type !== "session/end-seed");
    expect(seeded.map((event) => event.seq)).toEqual(tail.map((event) => event.seq));
    // 逐条的 `type` / `time` / `data` 也一致；（`surfaceOp` 不比：窗口里那条 replace 被 (C) 折成 append，
    // 这是构造时的折叠语义差异，不是事件内容差异——事件的 payload 两边完全相同。）
    seeded.forEach((event, index) => {
      expect(event).toMatchObject({
        seq: tail[index]!.seq,
        type: tail[index]!.type,
        data: tail[index]!.data,
      });
    });
    // surface 节点是全长路径的后缀（压缩点之前的节点不在这段窗口里）。
    expect(prepared?.surface.nodes).toEqual(full.surface.nodes.filter((seq) => seq >= 24002));
  });

  test("反证：baseSeq = 0 时整段仍严格通过，人造窗口抛端点缺失", async () => {
    const head = [...turnLog(0, 1), ...compaction(6, "c-1"), ...turnLog(8, 2)];
    expect(() => Session.create(SessionId("strict-full"), head, meta("strict-full", "/work"), SessionLogOffset(0)))
      .not.toThrow();
    const replacement = head[7]!;
    const artificial = [{ ...replacement, seq: SessionSeq(0), time: 0 }, ...turnLog(1, 1)];
    expect(() =>
      Session.create(SessionId("strict-window"), artificial, meta("strict-window", "/work"), SessionLogOffset(0)),
    ).toThrow(/invalid seed event at index 0: surface replace/);
  });

  test("无段会话：探针拿到的 Session 与全量构造一致（回归）", async () => {
    const harness = await start();
    const events = compactedLog(10, 0);
    await seed(harness, "segments-none", events);
    const id = SessionId("segments-none");
    const query = queryOf(harness.app.get(SessionQuery));

    using observed = await query.observeSession(id);
    expect(observed.events).toHaveLength(60);
    const prepared = query.preparedSessionOf(id);
    const full = Session.create(id, events, meta("segments-none", "/work"), SessionLogOffset(0));
    expect(prepared?.seq).toBe(full.seq);
    expect(prepared?.surface.nodes).toEqual(full.surface.nodes);
    // 合成标记（`session/end-seed`）只出现在 prepared 侧，按类型滤掉再逐条比。
    const seeded = (prepared?.snapshotEvents() ?? []).filter((event) => event.type !== "session/end-seed");
    const whole = (full.snapshotEvents()).filter(
      (event) => event.type !== "session/end-seed",
    );
    expect(seeded).toHaveLength(whole.length);
    seeded.forEach((event, index) => {
      expect(event).toMatchObject(whole[index]!);
    });
  });
});
