// `session/follow` 的首帧**就是一页历史**：事件走窗口读、投影走检查点行（`cachedSnapshot`）。
// 前端首屏慢的真根因是 `follow` 走全量读——它不传 `window`，投影只能折整段日志。
//
// 判据：
//   A. 有检查点行（常态）：首帧的事件行读 == 窗口大小（`maxMessages × EVENTS_PER_MESSAGE`），
//      页 / cursor / hasMore 与全量读逐字段一致，`projections` 的值与全量折叠逐键相等（允许 `asOfSeq` 更低）；
//   B. 无检查点行（冷启动，**唯一**退回全量的场景）：整段读、没有窗口读，帧仍与全量读一致；
//   C. 拿不到存储末端（`stat` 不报 `eventCount`）：不传窗口，行为与今天一致；
//   D. `activate` 的晋级租约带着 `projections`（上游 `presetForObservation` 要求它，缺了就激活不了）。
//
// 只在这里引 vendor 的 `WebController` / `HistoryController`：判据就长在那两个文件上（窗口怎么开、帧怎么拼），
// 换一份实现来测等于测自己（与 `session-observation-window.spec` 同一口径）。
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { SessionId, type SessionEvent, type SessionObservation } from "@morlay/dsh-session/contract";
import { SessionTurnOutline } from "@morlay/dsh-session";
import type { SessionProjectionCache } from "@morlay/dsh-session/contract";
import type { SessionFollowFrame } from "../../../../../../vendor/deepseek-harness/packages/api/session-controller/src/types.ts";
import { meta, turnLog } from "@morlay/dsh-session/testing";
import { SessionPersistenceRdb } from "@morlay/session-rdb";
import { WebController } from "../../../../../../vendor/deepseek-harness/packages/api/session-controller/src/web/controller.ts";
import { HistoryController, history } from "../../../../../../vendor/deepseek-harness/packages/api/session-controller/src/history/controller.ts";
import { asImpl } from "./support/as-impl.ts";
import { createCtx, mountOnto, type MountedContext as Context } from "../../__tests__/support/base.ts";

// 一条 seq 连续、每回合都闭合的日志：10 个回合 × 6 条 = 60 条（用户消息在 6n+2，助手在 6n+3）。
function longLog(): SessionEvent[] {
  return Array.from({ length: 10 }, (_, index) => turnLog(index * 6, index + 1)).flat();
}

// 读的账单：整段读取了几行（`getEventRows`）+ 窗口读取了几行（`selectEventRows`）。
function countReads(persistence: SessionPersistenceRdb): { whole: number[]; windowed: number[] } {
  const reads = persistence.backend.reads;
  const counts = { whole: [] as number[], windowed: [] as number[] };
  const originalWhole = reads.getEventRows.bind(reads);
  reads.getEventRows = async (id, from, to) => {
    const rows = await originalWhole(id, from, to);
    counts.whole.push(rows.length);
    return rows;
  };
  const originalWindow = reads.selectEventRows.bind(reads);
  reads.selectEventRows = async (id, condition) => {
    const rows = await originalWindow(id, condition);
    counts.windowed.push(rows.length);
    return rows;
  };
  return counts;
}

interface Harness {
  readonly ctx: Context;
  readonly cache: SessionProjectionCache;
  readonly dispose: () => Promise<void>;
}

// 检查点缓存按服务名发布（@Injectable({ name: "sessionProjectionCache" })），而实现是**结构**实现契约的
// （implements，不是 extends），所以按形状认，不用 instanceof、也不写断言。
function isProjectionCache(value: unknown): value is SessionProjectionCache {
  return typeof value === "object" && value !== null
    && "cachedSnapshot" in value && "write" in value;
}

async function harness(): Promise<Harness> {
  const ctx = createCtx();
  await ctx.plugin(SessionTurnOutline);
  const mounted = await mountOnto(ctx, { config: { type: "sqlite", path: ":memory:" } });
  onTestFinished(() => mounted.dispose());
  const cache = ctx.get("sessionProjectionCache");
  if (!isProjectionCache(cache)) throw new Error("session projection cache is not mounted");
  return { ctx: mounted.ctx, cache, dispose: () => mounted.dispose() };
}

// 一条已经落盘、且**写路径见过**的会话：检查点行因此存在（常态）。
async function preparedSession(harnessed: Harness, id: SessionId): Promise<void> {
  const { ctx, cache } = harnessed;
  ctx.sessions.create(id, { meta: meta(String(id), "/work"), seed: longLog() });
  const live = ctx.sessions.get(id);
  if (live === undefined) throw new Error("session was not created");
  await ctx.sessions.flush(live);
  await cache.write(live);
}

const signal = new AbortController().signal;

// 首帧（`snapshot`）与它交给晋级流程的租约：`follow` 之后是无穷的增量流，拿到首帧就断开。
async function firstFrame(
  ctx: Context,
  request: { readonly sessionId: SessionId; readonly maxMessages?: number; readonly activate?: true },
): Promise<{ readonly frame: Extract<SessionFollowFrame, { type: "snapshot" }>; readonly promoted: SessionObservation[] }> {
  const promoted: SessionObservation[] = [];
  // `ctx` 本身就是 cordis ctx（`SessionTestContext = Context & { sessions … }`），
  // 而上游 `WebController` 收的正是 `Context`——加宽面交给它，不需要再断言一次。
  const host = ctx;
  const web = new WebController(host, new HistoryController(host), (observation) => {
    promoted.push(observation);
  });
  const frames = web.follow(
    { address: { kind: "session", sessionId: request.sessionId }, ...request },
    signal,
  );
  for await (const frame of frames) {
    if (frame.type === "snapshot") return { frame, promoted };
  }
  throw new Error("follow produced no opening snapshot");
}

describe("session/follow 的首帧读", () => {
  test("有检查点行：事件只读窗口那几行，投影取缓存行，页与全量读逐字段一致", async () => {
    const harnessed = await harness();
    try {
      const id = SessionId("follow-cached");
      await preparedSession(harnessed, id);
      const counts = countReads(asImpl(SessionPersistenceRdb, harnessed.ctx.sessionPersistence, "sessionPersistence"));

      // 全量路径（今天的行为）作基线：整段的事件 + 折叠出来的投影。
      using full = await harnessed.ctx.sessionQuery.observeSession(id, { projectionMode: "all" });
      const fullPage = history(full, { maxMessages: 4 });
      const fullProjections = full.projections;
      if (fullProjections === undefined) throw new Error("projection registry is not mounted");
      counts.whole.length = 0;
      counts.windowed.length = 0;

      const { frame, promoted } = await firstFrame(harnessed.ctx, { sessionId: id, maxMessages: 4, activate: true });
      // 窗口 = [60 - 4 × 10, 尾部)：事件行只读 **40 行**（= maxMessages × EVENTS_PER_MESSAGE），不是 60 行，
      // 也没有任何整段取行——投影来自检查点行，零 I/O。
      expect(counts.windowed).toEqual([40]);
      expect(counts.whole).toEqual([]);
      expect(frame.cursor).toBe(fullPage.cursor);
      expect(frame.hasMore).toBe(fullPage.hasMore);
      expect(frame.records).toEqual(fullPage.records);
      // 允许 stale（`asOfSeq` 更低），值必须逐个相等：缓存行是别人算过的水位，永远不是错的。
      expect(frame.projections.values).toEqual(fullProjections.values);
      // 晋级租约要带投影：上游 `presetForObservation` 缺它会抛（激活就没了）。
      expect(promoted).toHaveLength(1);
      expect(promoted[0]?.projections).toBeDefined();
      for (const lease of promoted) lease[Symbol.dispose]();
    } finally {
      await harnessed.dispose();
    }
  });

  test("无检查点行（冷启动）：这是唯一退回全量的场景——整段读、没有窗口读", async () => {
    const harnessed = await harness();
    try {
      const id = SessionId("follow-cold");
      // 直接写库（不经 live 会话）：写路径的检查点监听看不到这次创建，于是**没有**检查点行。
      const write = asImpl(SessionPersistenceRdb, harnessed.ctx.sessionPersistence, "sessionPersistence");
      await write.createAndAppend(meta("follow-cold", "/work"), longLog());
      const counts = countReads(asImpl(SessionPersistenceRdb, harnessed.ctx.sessionPersistence, "sessionPersistence"));

      const { frame } = await firstFrame(harnessed.ctx, { sessionId: id, maxMessages: 4 });
      // 没有行 → 窗口给不出投影 → 退回全量：整段取 60 行，窗口一次都不读。
      expect(counts.whole).toEqual([60]);
      expect(counts.windowed).toEqual([]);

      using full = await harnessed.ctx.sessionQuery.observeSession(id, { projectionMode: "all" });
      const fullProjections = full.projections;
      if (fullProjections === undefined) throw new Error("projection registry is not mounted");
      expect(frame.records).toEqual(history(full, { maxMessages: 4 }).records);
      expect(frame.projections.values).toEqual(fullProjections.values);
    } finally {
      await harnessed.dispose();
    }
  });

  test("拿不到存储末端：不传窗口，行为与今天一致", async () => {
    const harnessed = await harness();
    try {
      const id = SessionId("follow-no-head");
      await preparedSession(harnessed, id);
      // 老实现 / 别的后端不报 `eventCount`：入口没有锚点，只能整段读（观察面也不会走窗口）。
      const persistence = harnessed.ctx.sessionPersistence;
      const originalStat = persistence.stat.bind(persistence);
      persistence.stat = async (sessionId, options) => {
        const snapshot = await originalStat(sessionId, options);
        return snapshot === undefined ? undefined : { header: snapshot.header, revision: snapshot.revision };
      };
      const counts = countReads(asImpl(SessionPersistenceRdb, persistence, "sessionPersistence"));

      const { frame } = await firstFrame(harnessed.ctx, { sessionId: id, maxMessages: 4 });
      expect(counts.windowed).toEqual([]);
      expect(frame.projections.values).toBeDefined();
      using full = await harnessed.ctx.sessionQuery.observeSession(id, { projectionMode: "none" });
      expect(frame.records).toEqual(history(full, { maxMessages: 4 }).records);
    } finally {
      await harnessed.dispose();
    }
  });
});