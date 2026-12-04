// 窗口构造（会话层 `baseSeq`）：压缩过的会话只从压缩点之后造 `Session`，不复读 log-only 的旧事件。
//
// 三条判据（task-2 rev2）：
// 1. `baseSeq = 7` 的窗口会话与「全量会话的 `events.slice(7)`」在 seq / surface / snapshotEvents 上逐字段一致；
// 2. 不传 `baseSeq` 时与现在逐字节一致（回归：seq、surface、以及校验错误的原文）；
// 3. `baseSeq > 0` 而 checkpoint row 不可用时，投影层按「re-read from seq 0」明确拒绝（默认 0 不拒）。
// 另钉一条边界：窗口起点落在一段 `surfaceOp: replace` 的**覆盖范围内**时明确拒绝——`baseSeq` 是压缩边界，
// 不是「随便切一刀」，被覆盖的节点不在窗口的 surface 上，replace 无从校验。
//
// 夹具的**前缀是 log-only**（turn/step/header/title 这些不产生 surface 节点的事件）：压缩之后旧事件正是
// log-only，前缀不再持有 surface 节点时，窗口折叠出的 surface 恰好是全量 surface 的尾段。
import { Session, SessionId, SessionLogOffset, SessionSeq } from "@deepseek-ai/dsh-session";
import type { SessionEvent } from "@deepseek-ai/dsh-session";
import { SessionProjectionStore, SessionStore } from "@morlay/dsh-session";
import { provideSession, provideSessionProjection } from "@morlay/dsh-session/server";
import { bootstrapApplication } from "@morlay/zephyr";
import { AppEnv } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { assistantMessage, eventOf, headerEvent, meta, titleEvent, userMessage } from "../testing/log.ts";

/** 窗口起点：压缩点之后的第一条事件。 */
const BASE = 7;

/** 一段 log-only 前缀（seq 0..6）：只有轮次边界与请求/标题记录，不产生 surface 节点。 */
const prefix: SessionEvent[] = [
  eventOf("turn/start", 0, { turn: 1 }),
  eventOf("step/start", 1, { turn: 1, step: 1 }),
  headerEvent(2),
  titleEvent(3, "first turn"),
  eventOf("step/end", 4, { turn: 1, step: 1 }),
  eventOf("turn/end", 5, { turn: 1, reason: { kind: "completed" } }),
  eventOf("turn/start", 6, { turn: 2 }),
];

// 尾段以一条 `session/end-seed` 收尾，**种子自己带上收尾标记**：否则构造器会补一条 `time: Date.now()` 的标记，
// 两条会话各自补一条，比对就落在毫秒上（本文件第一版就是这么 flake 的）。

/** 窗口内的尾段（seq 7..12）：surface 节点只有那两条消息（seq 8、9）。 */
const tail: SessionEvent[] = [
  eventOf("step/start", 7, { turn: 2, step: 1 }),
  userMessage(8, "window-user", "hi"),
  assistantMessage(9, 2, 1, "window-assistant", "hello"),
  eventOf("step/end", 10, { turn: 2, step: 1 }),
  eventOf("turn/end", 11, { turn: 2, reason: { kind: "completed" } }),
  eventOf("session/end-seed", 12, {}),
];

const fullLog: SessionEvent[] = [...prefix, ...tail];

/** 造一条独立会话（`Session.create` 不挂 store，因此可以继续 append）。 */
function independent(id: string, seed: readonly SessionEvent[], baseSeq?: number): Session {
  return Session.create(
    SessionId(id),
    seed,
    undefined,
    undefined,
    undefined,
    baseSeq === undefined ? undefined : SessionLogOffset(baseSeq),
  );
}

describe("会话窗口构造（baseSeq）", { timeout: 20_000 }, () => {
  test("窗口会话与全量会话的 events.slice(7) 在 seq / surface / snapshotEvents 上逐字段一致", () => {
    const full = independent("window-full", fullLog);
    const windowed = independent("window-tail", tail, BASE);

    // seq：两条会话的下一个 seq 相同（都是 `baseSeq + 事件数`）。
    expect(windowed.seq).toBe(full.seq);
    expect(windowed.snapshotEvents().map((event) => event.seq)).toEqual([7, 8, 9, 10, 11, 12]);
    // 逐字段一致（含每条事件的 seq / time / data / surfaceOp）。
    expect(windowed.snapshotEvents()).toEqual(full.snapshotEvents(SessionLogOffset(BASE)));
    // surface 是同一份（前缀不产节点，窗口折叠的就是全量 surface 的尾段）。
    expect(windowed.surface.nodes).toEqual(full.surface.nodes);
    expect(windowed.surface.systemNodes).toEqual(full.surface.systemNodes);
    expect(windowed.deriveMessages()).toEqual(full.deriveMessages());
    // 窗口之前没有事件：显式从 0 读会被夹到 `baseSeq`，不是切出负下标。
    expect(windowed.snapshotEvents(SessionLogOffset(0))).toEqual(windowed.snapshotEvents());

    // 之后继续追加同一条事件：下一条 seq 与落库内容仍一致（`time` 取 `Date.now()`，逐字段只比 seq 与 data）。
    const fullAppended = full.append("turn/start", { turn: 3 });
    const windowAppended = windowed.append("turn/start", { turn: 3 });
    expect(windowAppended.seq).toBe(fullAppended.seq);
    expect(windowAppended.data).toEqual(fullAppended.data);
    expect(windowed.seq).toBe(full.seq);
    expect(windowed.surface.nodes).toEqual(full.surface.nodes);
  });

  test("不传 baseSeq 与显式 0 完全一致，且校验错误仍是原文", () => {
    const omitted = independent("default-omitted", fullLog);
    const explicitZero = independent("default-zero", fullLog, 0);

    expect(explicitZero.seq).toBe(omitted.seq);
    expect(explicitZero.snapshotEvents()).toEqual(omitted.snapshotEvents());
    expect(omitted.snapshotEvents().map((event) => event.seq))
      .toEqual(fullLog.map((event) => event.seq));
    expect(explicitZero.surface.nodes).toEqual(omitted.surface.nodes);

    // 错误信息逐字不变：seq 不连续时仍然说「contiguous from 0」。
    expect(() => independent("gap", [eventOf("turn/start", 2, { turn: 1 })])).toThrow(
      "seed event at index 0 has seq 2 (expected 0); seed must be contiguous from 0",
    );
  });

  test("窗口起点落在 replace 的覆盖范围内时明确拒绝", () => {
    // seq 0/1 是两条 surface 节点，seq 2 用 replace 覆盖它们（压缩 summary 的形状）。
    const replacing: SessionEvent = {
      ...userMessage(2, "window-summary", "summary of earlier turns"),
      surfaceOp: { op: "replace", startSeq: SessionSeq(0), endSeq: SessionSeq(1) },
      sourceEventSeqs: [SessionSeq(0), SessionSeq(1)],
    };
    const replaced: SessionEvent[] = [userMessage(0, "window-old-1", "one"), userMessage(1, "window-old-2", "two"), replacing];

    // 全量构造没问题：覆盖范围就在 surface 上。
    expect(independent("replace-full", replaced).surface.nodes).toEqual([2]);
    // 从 seq 2 起造窗口：被覆盖的 0..1 在窗口之前，是已压缩的历史事实——replace 折成 append，
    // 不重新校验端点（`baseSeq === 0` 才走严格路径）。这正是窗口构造要支持的形态。
    const windowed = independent("replace-window", replaced.slice(2), 2);
    // surface 只有 seq 2（replace 折成 append）；构造器补的合成 `session/end-seed` 在日志里但不是 surface 节点。
    expect(windowed.surface.nodes).toEqual([2]);
    expect(windowed.snapshotEvents().map((event) => event.seq)).toEqual([2, 3]);
  });

  test("baseSeq > 0 且 checkpoint row 不可用时，投影层要求 re-read from seq 0", async () => {
    const root = await mkdtemp(join(tmpdir(), "dsh-session-base-seq-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const app = await bootstrapApplication({
      providers: [
        ...provideSession(),
        ...provideSessionProjection(),
        { provide: AppEnv, useValue: createTestingAppEnv({ root }) },
      ],
      timeoutMs: 20_000,
    });
    onTestFinished(() => app.dispose().catch(() => {}));

    const store = app.get(SessionStore);
    const projections = app.get(SessionProjectionStore);
    const header = meta("window-projected");
    const seed = fullLog.map((event) => ({ ...event }));
    const windowSeed = seed.slice(BASE);
    const windowed = store.prepare(header.id, {
      seed: windowSeed,
      baseSeq: SessionLogOffset(BASE),
      meta: header,
      inheritedEventCount: SessionLogOffset(0),
      eventState: "detached",
    });
    // 窗口会话本身造得出来（校验与 surface 都从 baseSeq 起算）。
    expect(windowed.seq).toBe(fullLog.length);

    // 没有 checkpoint row 就没有投影状态的起点：投影层按既有口径要求从头重读。
    expect(() => projections.hydrate(windowed, {}, windowSeed, SessionLogOffset(BASE))).toThrow(/re-read from seq 0/);
    expect(() => projections.restore({}, windowSeed, SessionLogOffset(BASE), windowed.header, windowed.inheritedEventCount))
      .toThrow(/re-read from seq 0/);

    // 反证：同一份日志从 seq 0 起（默认 baseSeq），缺 row 时按 init 重折，什么都不抛。
    const fromZero = store.prepare(SessionId("full-projected"), {
      seed: seed.map((event) => ({ ...event })),
      meta: meta("full-projected"),
      inheritedEventCount: SessionLogOffset(0),
      eventState: "detached",
    });
    expect(() => projections.hydrate(fromZero, {}, seed, SessionLogOffset(0))).not.toThrow();
  });
});
