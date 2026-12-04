// 分页观察：窗口读只反序列化窗口那几行，翻页结果与全量读一致；窗口盖不住就退回全量重算。
//
// 判据：
//   1. 同一 `(throughSeq, beforeSeq, maxMessages)` 下，窗口读与全量读给出**同一页**（逐字段）；
//   2. 窗口读只读窗口那几行（`load` 一次都不调，事件行读 == 窗口大小），且不进观察缓存；
//   3. 生产入口 `session/page`（`HistoryController.events`）真的传窗口；普通地址传、子代理地址不传；
//   4. 窗口下界挡住的页：显式**第二遍**全量读重算，结果仍与全量读逐字段一致。
//
// 翻页本身在上游 `api/session-controller`：这里按仓库既有做法（`session-mode` 的 spec）直接引 vendor 源码，
// 因为窗口语义的判据就在那个 `history()` 上，换一份实现来测等于测自己。
import { asImpl } from './support/as-impl.ts';
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { SessionId, type SessionEvent } from "@morlay/dsh-session/contract";
import { SessionPersistenceRdb } from "@morlay/session-rdb";
import { meta, turnLog } from "@morlay/dsh-session/testing";
import { HistoryController, history } from "../../../../../../vendor/deepseek-harness/packages/api/session-controller/src/history/controller.ts";
import {
  mount as mountHarness,
  type MountedContext as Context,
} from "../../__tests__/support/base.ts";
import { persistenceOf, queryOf } from "../../__tests__/support/impl.ts";
import { numberOf } from "../../__tests__/support/sqlite.ts";
import { recordView } from "../../data/record.ts";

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

async function harness(): Promise<{ ctx: Context; dispose: () => Promise<void> }> {
  return await mountHarness({ config: { type: "sqlite", path: ":memory:" } });
}

// 一条 seq 连续、每回合都闭合的日志：10 个回合 × 6 条 = 60 条（用户消息在 6n+2，助手在 6n+3）。
function longLog(): SessionEvent[] {
  return Array.from({ length: 10 }, (_, index) => turnLog(index * 6, index + 1)).flat();
}

// 读的账单：`load`（整段读的唯一入口）几次 + 每次事件行读回了几行。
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

// 一页里每条记录的事件 seq（判据用：页的边界比整块记录更好读）。
function seqsOf(records: readonly { readonly type: string }[]): number[] {
  // 记录可能带 `event`（事件页）也可能不带（log-only 页）：按记录读那一格，缺了给 -1。
  return records.map((record) => {
    const event = recordView(record)?.["event"];
    return event === undefined ? -1 : numberOf(event, "seq");
  });
}

async function seed(ctx: Context, id: string): Promise<void> {
  const persistence = persistenceOf(ctx.sessionPersistence);
  await persistence.createAndAppend(meta(id, "/work"), longLog());
}

describe("分页观察的窗口读", () => {
  test("窗口读只反序列化窗口那几行，翻页结果与全量读逐字段一致", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    await seed(ctx, "window-page");
    const id = SessionId("window-page");
    const query = ctx.sessionQuery;

    // 窗口 = 最后两轮的 20 条（seq 40..59）；第一页落在 [50, 60)，整页都在窗口之内。
    const counts = countReads(asImpl(SessionPersistenceRdb, ctx.sessionPersistence, "sessionPersistence"));
    using windowed = await query.observeSession(id, {
      projectionMode: "none",
      window: { fromSeq: 40, toSeq: 60 },
    });

    // 窗口读的账：没有整段读（`load` 0 次），事件行只反序列化窗口那 20 行（不是 60 行）。
    expect(counts.loads).toBe(0);
    expect(counts.rows).toEqual([20]);
    // 窗口不进观察缓存：接着做一次全量观察必须真读一次（否则等于拿窗口切面冒充完整切面）。
    using full = await query.observeSession(id, { projectionMode: "none" });
    expect(counts.loads).toBe(1);
    expect(windowed.windowFromSeq).toBe(40);
    expect(windowed.events).toEqual(full.events.slice(40, 60));
    // 游标是**日志 head**（59），不是窗口末条（49）：窗口读与全量读报同一个切面末端。
    expect(windowed.cursor).toBe(59);
    // 窗口的切面不能当完整切面复用：它没有投影，也不该进缓存被别的读拿去用。
    expect(windowed.projections).toBeUndefined();

    // 同一个翻页请求，两条路给出同一页（record 的 event 逐字段相等）。
    const firstPage = { maxMessages: 4 };
    const fullPage = history(full, firstPage);
    const windowedPage = history(windowed, firstPage);
    expect(windowedPage).toEqual(fullPage);
    expect(fullPage.hasMore).toBe(true);
    // 全量读的切法本身也要钉住（`paginate` 成了 `paginateRange` 的包装，切法不能漂）：
    // 第 4 条消息是 seq 50 的用户消息，所以这一页是 [50, 59] 这 10 条。
    expect(seqsOf(fullPage.records)).toEqual([50, 51, 52, 53, 54, 55, 56, 57, 58, 59]);
    expect(fullPage.records.at(-1)).toEqual({ type: "event", event: full.events[59] });

    // 再往前翻一页：`beforeSeq` 指向上页的起点，页仍落在窗口之内（cut = 44 ≥ 40）。
    const secondPage = { maxMessages: 2, beforeSeq: 50 };
    expect(history(windowed, secondPage)).toEqual(history(full, secondPage));
    expect(seqsOf(history(full, secondPage).records)).toEqual([44, 45, 46, 47, 48, 49]);
  });

  test("窗口盖不住要翻的那一页时：窗口读只给窗口里的那一段，并且说没有更早的了", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    await seed(ctx, "window-edge");
    const id = SessionId("window-edge");
    const query = ctx.sessionQuery;

    using full = await query.observeSession(id, { projectionMode: "none" });
    using windowed = await query.observeSession(id, {
      projectionMode: "none",
      window: { fromSeq: 40, toSeq: 60 },
    });

    // 这一页要从 seq 38 起才够 4 条消息：窗口从 40 起，所以只能给 [40, 50)。
    const request = { maxMessages: 4, beforeSeq: 50 };
    const fullPage = history(full, request);
    const windowedPage = history(windowed, request);
    expect(fullPage.records.map((record) => "event" in record ? record.event.seq : -1)).toContain(38);
    expect(windowedPage.records.map((record) => "event" in record ? record.event.seq : -1)[0]).toBe(40);
    // `hasMore` 只回答"窗口里还有更早的吗"：窗口起点之下属于选窗口那个人负责的历史。
    expect(windowedPage.hasMore).toBe(false);
    // 游标是这次读的切面末端（窗口末条 59），不是页尾：页尾由 `records` 自己表达。
    expect(windowedPage.cursor).toBe(59);
  });

  test("只给 fromSeq 的窗口读到尾部：末条就是库里的 head", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    await seed(ctx, "window-tail");
    const id = SessionId("window-tail");
    const query = ctx.sessionQuery;

    const counts = countReads(asImpl(SessionPersistenceRdb, ctx.sessionPersistence, "sessionPersistence"));
    using windowed = await query.observeSession(id, { projectionMode: "none", window: { fromSeq: 40 } });
    using full = await query.observeSession(id, { projectionMode: "none" });

    expect(counts.rows).toEqual([20]);
    expect(windowed.events).toEqual(full.events.slice(40));
    expect(windowed.windowFromSeq).toBe(40);
    expect(windowed.cursor).toBe(59);
    // 这一页与全量读的最后两轮是同一条：翻页结果一致。
    expect(history(windowed, { maxMessages: 4 })).toEqual(history(full, { maxMessages: 4 }));
  });
});

// ---- 生产入口：`session/page` 真的传窗口 ----

// 一条消息稀疏的日志：每个"有消息的回合"后面夹 12 个空回合（24 条 log-only），
// 于是每条消息约 15 条事件——超过 `EVENTS_PER_MESSAGE`（10），maxMessages 一大窗口就盖不住。
function sparseLog(blocks: number): SessionEvent[] {
  const events: SessionEvent[] = [];
  for (let block = 0; block < blocks; block++) {
    events.push(...turnLog(events.length, block * 13 + 1));
    for (let empty = 0; empty < 12; empty++) {
      events.push(...turnLog(events.length, block * 13 + 2 + empty, { users: [] }));
    }
  }
  return events;
}

// `HistoryController.events` 要的那点 ctx：`sessionQuery` 走我们的真实实现，只是把 options 记下来。
function controllerOver(
  ctx: Context,
  seen: Array<{ readonly window?: { readonly fromSeq?: number; readonly toSeq?: number } }>,
): HistoryController {
  const query = queryOf(ctx.sessionQuery);
  const host: unknown = {
    sessionQuery: {
      observeSession: async (sessionId: SessionId, options?: Record<string, unknown>) => {
        seen.push((options ?? {}));
        return await query.observeSession(sessionId, options);
      },
    },
    // 首屏锚点走 `stat().eventCount`：入口按名字取 `sessionPersistence`。
    get: (name: string) => (name === "sessionPersistence" ? ctx.sessionPersistence : undefined),
    on: () => () => undefined,
    effect: () => () => undefined,
  };
  if (!isHistoryHost(host)) {
    throw new TypeError("[observation-window spec] HistoryController 要的 ctx 面不完整");
  }
  return new HistoryController(host);
}

const signal = new AbortController().signal;

describe("session/page 的窗口", () => {
  test("普通地址传窗口：只读窗口那几行，页与全量读逐字段一致", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    await seed(ctx, "page-window");
    const id = SessionId("page-window");
    const seen: Array<{ readonly window?: { readonly fromSeq?: number; readonly toSeq?: number } }> = [];
    const controller = controllerOver(ctx, seen);
    const counts = countReads(asImpl(SessionPersistenceRdb, ctx.sessionPersistence, "sessionPersistence"));

    const page = await controller.events(
      { address: { kind: "session", sessionId: id }, maxMessages: 4, beforeSeq: 50 },
      signal,
    );

    // 窗口 = [50 - 4 × 10, 50) = [10, 50)：只读 40 行（不是 60 行），且只读一遍（页没触到下界）。
    expect(seen).toHaveLength(1);
    expect(seen[0]?.window).toEqual({ fromSeq: 10, toSeq: 50 });
    expect(counts.loads).toBe(0);
    expect(counts.rows).toEqual([40]);

    using full = await ctx.sessionQuery.observeSession(id, { projectionMode: "none" });
    // 逐字段全等（含 `cursor`）：窗口租约的游标是日志 head，不是窗口末条。
    expect(page).toEqual(history(full, { maxMessages: 4, beforeSeq: 50 }));
  });

  test("窗口盖不住这一页时：显式第二遍全量读，页仍与全量读一致", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    // 要的是本包那份实现（`createAndAppend` 在实现类上）：按类判一次，形状不必另抄。
    const persistence = asImpl(SessionPersistenceRdb, ctx.sessionPersistence, "sessionPersistence");
    await persistence.createAndAppend(meta("page-clipped", "/work"), sparseLog(4));
    const id = SessionId("page-clipped");
    const seen: Array<{ readonly window?: { readonly fromSeq?: number; readonly toSeq?: number } }> = [];
    const controller = controllerOver(ctx, seen);

    const page = await controller.events(
      { address: { kind: "session", sessionId: id }, maxMessages: 3, beforeSeq: 90 },
      signal,
    );

    // 第一遍：窗口 = [90 - 3 × 10, 90) = [60, 90)，但这一页的 3 条消息要从 seq 33 起才够，
    // 于是页停在窗口下界（`hasMore=false` 已不可信）→ 第二遍不带窗口，全量重读重算。
    expect(seen).toHaveLength(2);
    expect(seen[0]?.window).toEqual({ fromSeq: 60, toSeq: 90 });
    expect(seen[1]?.window).toBeUndefined();
    // 这里是**估算**地板（不是压缩段给的）：不带 `windowFloorAuthoritative`，所以 `clipped` 照判、照回退。
    expect(recordView(seen[0])?.["windowFloorAuthoritative"]).toBeUndefined();

    using full = await ctx.sessionQuery.observeSession(id, { projectionMode: "none" });
    expect(page).toEqual(history(full, { maxMessages: 3, beforeSeq: 90 }));
    // 页确实伸到窗口下界之下（33 < 60）：窗口读那一遍给不出这一段，只能回退。
    expect(seqsOf(page.records)[0]).toBe(33);
  });

  test("子代理地址不传窗口：它要 projections，仍走全量", async () => {
    // 子代理地址的准入读 `projections.values.subagent`（描述符），窗口观察按设计不折投影，
    // 所以这里断言"不带 window"。判据是 `events()` 的决策，用一份手搭切面把地址校验喂过去即可。
    const childId = SessionId("subagent-child");
    const parentId = SessionId("subagent-parent");
    const events = turnLog(0, 1);
    const observation = {
      source: "prepared",
      header: {
        version: 4,
        id: childId,
        createdAt: 1000,
        cwd: "/work",
        isSeeded: false,
        origin: "subagent",
        parentSession: parentId,
      },
      inheritedEventCount: 0,
      events,
      cursor: 5,
      projections: { asOfSeq: 5, values: { subagent: { seq: 3, mode: "unknown" } } },
      retain: () => observation,
      [Symbol.dispose]: () => undefined,
    };
    const seen: Array<{ readonly window?: { readonly fromSeq?: number; readonly toSeq?: number } }> = [];
    const host: unknown = {
      sessionQuery: {
        observeSession: async (_sessionId: SessionId, options?: Record<string, unknown>) => {
          seen.push((options ?? {}));
          return observation;
        },
      },
      on: () => () => undefined,
      effect: () => () => undefined,
    };
    if (!isHistoryHost(host)) {
      throw new TypeError("[observation-window spec] HistoryController 要的 ctx 面不完整");
    }
    const controller = new HistoryController(host);

    const page = await controller.events(
      {
        address: { kind: "subagent", parentSessionId: parentId, childSessionId: childId, mode: "unknown" },
        maxMessages: 4,
        beforeSeq: 4,
      },
      signal,
    );

    expect(seen).toHaveLength(1);
    expect(seen[0]?.window).toBeUndefined();
    expect(page.records.length).toBeGreaterThan(0);
  });

  test("首屏也走窗口：没有 beforeSeq 时用存储末端当锚点，页仍与全量读逐字段一致", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    await seed(ctx, "page-first");
    const id = SessionId("page-first");
    const seen: Array<{ readonly window?: { readonly fromSeq?: number; readonly toSeq?: number } }> = [];
    const controller = controllerOver(ctx, seen);
    const counts = countReads(asImpl(SessionPersistenceRdb, ctx.sessionPersistence, "sessionPersistence"));

    // 首屏：既没有 `beforeSeq` 也没有 `throughSeq`，锚点来自 `stat().eventCount`（= head 59 → end 60）。
    const page = await controller.events(
      { address: { kind: "session", sessionId: id }, maxMessages: 4 },
      signal,
    );

    // 窗口 = [60 - 4 × 10, 尾部) = [20, …)：事件行读 **40 行**（= maxMessages × EVENTS_PER_MESSAGE），不是 60。
    expect(seen).toHaveLength(1);
    expect(seen[0]?.window).toEqual({ fromSeq: 20 });
    expect(counts.loads).toBe(0);
    expect(counts.rows).toEqual([40]);

    using full = await ctx.sessionQuery.observeSession(id, { projectionMode: "none" });
    // 逐字段一致，包括 `cursor`（窗口租约的游标是日志 head 59）。
    expect(page).toEqual(history(full, { maxMessages: 4 }));
    expect(page.cursor).toBe(59);
  });

  test("后端不报 eventCount 时：首屏退回整段读，结果一致", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    await seed(ctx, "page-no-count");
    const id = SessionId("page-no-count");
    // `stat` 就在实现类上（契约面也是它）：按类判一次即可，`stat` 的返回类型由实现自己给。
    const persistence = asImpl(SessionPersistenceRdb, ctx.sessionPersistence, "sessionPersistence");
    // 老实现 / 别的后端不给 `eventCount`：观察面与入口都必须退回整段读（兼容性靠这条钉住）。
    const originalStat = persistence.stat.bind(persistence);
    persistence.stat = async (sessionId, options) => {
      const snapshot = await originalStat(sessionId, options);
      return snapshot === undefined ? undefined : { header: snapshot["header"], revision: snapshot["revision"] };
    };
    const seen: Array<{ readonly window?: { readonly fromSeq?: number; readonly toSeq?: number } }> = [];
    const host: unknown = {
      sessionQuery: {
        observeSession: async (sessionId: SessionId, options?: Record<string, unknown>) => {
          seen.push((options ?? {}));
          return await ctx.sessionQuery.observeSession(sessionId, options);
        },
      },
      get: (name: string) => (name === "sessionPersistence" ? persistence : undefined),
      on: () => () => undefined,
      effect: () => () => undefined,
    };
    if (!isHistoryHost(host)) {
      throw new TypeError("[observation-window spec] HistoryController 要的 ctx 面不完整");
    }
    const controller = new HistoryController(host);
    const counts = countReads(asImpl(SessionPersistenceRdb, persistence, "sessionPersistence"));

    const page = await controller.events(
      { address: { kind: "session", sessionId: id }, maxMessages: 4 },
      signal,
    );

    // 没有锚点 → 不传窗口（全量读）；窗口请求即使误传也会因缺 `eventCount` 被观察面挡回去。
    expect(seen).toHaveLength(1);
    expect(seen[0]?.window).toBeUndefined();
    expect(counts.loads).toBe(1);
    using full = await ctx.sessionQuery.observeSession(id, { projectionMode: "none" });
    expect(page).toEqual(history(full, { maxMessages: 4 }));
  });

  test("handle.read(offset, length) 只读区间那几行：范围读进 WHERE，不再读整段再 slice", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    await seed(ctx, "handle-range");
    const persistence = asImpl(SessionPersistenceRdb, ctx.sessionPersistence, "sessionPersistence");
    // 账单挂在读面的 `getEventRows` 上：这是 handle 读的唯一取行入口。
    const counts: number[] = [];
    const reads = persistence.backend.reads;
    const originalRows = reads.getEventRows.bind(reads);
    reads.getEventRows = async (id, from, to) => {
      const rows = await originalRows(id, from, to);
      counts.push(rows.length);
      return rows;
    };

    const handle = await persistence.open(SessionId("handle-range"), "read");
    // `open("read")` 自己仍读一次整段（建游标 + 校验，见交付说明）——这里只量 `read` 的账。
    counts.length = 0;
    try {
      const window = await handle.read(10, 5);
      expect(window.events.map((event) => event.seq)).toEqual([10, 11, 12, 13, 14]);
      // 5 行，不是整段的 60 行。
      expect(counts).toEqual([5]);

      const rest = await handle.read(40);
      expect(rest.events).toHaveLength(20);
      expect(counts).toEqual([5, 20]);
    } finally {
      await handle.close();
    }
  });

  test("窗口读只读窗口大小的行，页与全量读逐字段一致", async () => {
    const { ctx, dispose } = await harness();
    onTestFinished(() => dispose());
    await seed(ctx, "lazy-window");
    const id = SessionId("lazy-window");
    const counts = countReads(asImpl(SessionPersistenceRdb, ctx.sessionPersistence, "sessionPersistence"));

    using windowed = await ctx.sessionQuery.observeSession(id, {
      projectionMode: "none",
      window: { fromSeq: 40, toSeq: 60 },
    });
    expect(windowed.events).toHaveLength(20);
    // 窗口读的账：没有整段读，事件行只读窗口那 20 行。
    expect(counts.loads).toBe(0);
    expect(counts.rows).toEqual([20]);

    const windowedPage = history(windowed, { maxMessages: 4 });
    using full = await ctx.sessionQuery.observeSession(id, { projectionMode: "none" });
    const fullPage = history(full, { maxMessages: 4 });
    expect(seqsOf(windowedPage.records)).toEqual(seqsOf(fullPage.records));
    expect(JSON.stringify(windowedPage.records)).toEqual(JSON.stringify(fullPage.records));
  });
});