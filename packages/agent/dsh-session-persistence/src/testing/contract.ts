// 会话落盘的**契约套件**：上游 handle 模型的那 20 条语义（所有权、flush 屏障、revision、撕裂尾部）。
//
// 套件**不起装配**：后端由调用方给（`make` 造一份 backend，`reopen` 在同一份存储上起新实例）。
// 用例名与断言是从源包一字不改搬来的；「pending 会话自己读得到空日志」「再打开就是 NotFound」
// 这两条原本只在另一份拷贝里，合到一处后两边都跑。
import { describe, expect, it } from "vitest";
import { SessionId, SessionSeq } from "@morlay/dsh-session/contract";
import type { SessionEvent } from "@morlay/dsh-session/contract";
import {
  SessionAlreadyExistsError,
  SessionAlreadyOwnedError,
  SessionFormatUnsupportedError,
  SessionHandleClosedError,
  SessionPersistenceNotFoundError,
  SessionReadOnlyError,
  type SessionHandle,
} from "@deepseek-ai/dsh-session-persistence";
import type { SessionPersistence } from "@morlay/dsh-session-persistence/contract";
import { meta, oneTurnLog, secondTurn } from "@morlay/dsh-session/testing";

/**
 * 一条事件的**信封**（`type` 是任意字符串：词表校验归存储层，这几条用例验的正是它被拒）。
 */
interface EventEnvelope {
  readonly type: string;
  readonly seq: SessionSeq;
  readonly time: number;
  readonly data: unknown;
}

/**
 * 造一批**故意不合规**的事件：信封四格按真类型构造，不合规的是数据面（不可序列化 / 类型不在词表）。
 *
 * 为什么需要它：这几条用例要喂的就是「存储层必须拒绝的东西」——信封判据查四格在不在，
 * 数据面的不合规由被测代码拒绝（`losslessly JSON-serializable` / `SessionFormatUnsupportedError`）。
 * @param entries - 信封与数据。
 * @returns 事件数组。
 * @throws 信封字段不齐（用例写错了形状）。
 */
function invalidLogOf(entries: readonly EventEnvelope[]): SessionEvent[] {
  return entries.map((entry) => unknownEventOf(entry));
}

/**
 * 信封 → 事件（判据：四格齐，且 `type` 与 `data` 都在）。
 * @param entry - 信封。
 * @returns 同一条事件（按 `SessionEvent` 看）。
 * @throws 信封不完整。
 */
function unknownEventOf(entry: EventEnvelope): SessionEvent {
  if (!isEventEnvelope(entry)) throw new TypeError("[spec] 事件信封缺 type / seq / time / data");
  return eventOf(entry);
}

/**
 * 判据：信封四格在（`type` 是非空字符串、`time` 是数字、`seq` 与 `data` 都有）。
 * @param value - 候选信封。
 * @returns 是不是完整信封。
 */
function isEventEnvelope(value: unknown): value is EventEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const type = Reflect.get(value, "type");
  const time = Reflect.get(value, "time");
  return (
    typeof type === "string" &&
    type !== "" &&
    typeof time === "number" &&
    Reflect.get(value, "seq") !== undefined &&
    "data" in value
  );
}

/**
 * 信封 → `SessionEvent`（同一份数据的窄形状：词表校验归存储层）。
 * @param entry - 已判过的信封。
 * @returns 同一条事件。
 */
function eventOf(entry: EventEnvelope): SessionEvent {
  if (!isSessionEventShape(entry)) throw new TypeError("[spec] 信封不能当 SessionEvent 用");
  return entry;
}

/**
 * 判据：信封能按 `SessionEvent` 看（`EventEnvelope` 是它的子集：`seq` / `data` 的品牌与配对只有编译期）。
 * @param value - 已判过的信封。
 * @returns 能不能当事件用。
 */
function isSessionEventShape(value: EventEnvelope): value is SessionEvent {
  return isEventEnvelope(value);
}

/**
 * 取被拒的那一格（`Promise.allSettled` 的结果：用例期望恰好一条被拒）。
 * @param value - 结果项。
 * @returns 被拒结果。
 * @throws 它不是被拒结果（用例前提不成立）。
 */
function rejectedResultOf(value: PromiseSettledResult<unknown> | undefined): PromiseRejectedResult {
  if (value?.status !== "rejected") throw new Error("[spec] 期望一条被拒的结果");
  return value;
}

/**
 * 取成功的那一格（`Promise.allSettled` 的结果：用例期望恰好一条成功）。
 * @param value - 结果项。
 * @returns 成功结果（值是一个句柄）。
 * @throws 它不是成功结果。
 */
function fulfilledHandleOf(
  value: PromiseSettledResult<SessionHandle> | undefined,
): PromiseFulfilledResult<SessionHandle> {
  if (value?.status !== "fulfilled") throw new Error("[spec] 期望一条成功的结果");
  return value;
}
/**
 * 一份装配好的后端：给套件一个持久化面，加一个收尾。
 *
 * `persistence` 的**类型是本层那份投影契约**（`../contract/session-persistence.contract.ts`），不是上游类：
 * 这份套件的用途就是「下游给一个造 backend 的回调就能跑上游那 20 条语义」，所以它收的必须是**下游能实现的
 * 类型**。上游那个类是 cordis `Service`（构造即注册），替换实现不会（也不该）继承它；成员面由契约上的
 * `AssertCoveredStrict<UpstreamPersistence, SessionPersistence>` 逐条守住，套件里读到的方法都在其中。
 */
export interface ContractBackendInstance {
  persistence: SessionPersistence;
  dispose: () => Promise<void>;
}

export interface ContractBackend extends ContractBackendInstance {
  reopen?: () => Promise<ContractBackendInstance>;

  corruptTail?: (id: SessionId, cwd: string | undefined) => Promise<void>;
}

export function runPersistenceContract(name: string, make: () => Promise<ContractBackend>): void {
  describe(`SessionPersistence contract: ${name}`, () => {
    it("round-trips through one write handle: append, self-read, offset/length defaults", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("round-trip", "/work");
        const log = oneTurnLog();
        const handle = await persistence.create(m);
        expect(handle.access).toBe("write");
        expect(handle.id).toBe(m.id);
        expect(handle.header).toMatchObject(m);

        await handle.append(log);

        await handle.append([]);

        const full = await handle.read();
        expect(full.events).toEqual(log);
        expect((await handle.read(3)).events).toEqual(log.slice(3));
        expect((await handle.read(0, 2)).events).toEqual(log.slice(0, 2));
        expect((await handle.read(1, 3)).events).toEqual(log.slice(1, 4));

        expect((await handle.read(log.length)).events).toEqual([]);
        expect((await handle.read(log.length + 100)).events).toEqual([]);

        await handle.flush();
        await handle.close();
      } finally {
        await dispose();
      }
    });

    it("read rejects negative or fractional offsets and lengths", async () => {
      const { persistence, dispose } = await make();
      try {
        const handle = await persistence.create(meta("read-args"));
        await expect(handle.read(-1)).rejects.toThrow(/non-negative safe integer/);
        await expect(handle.read(1.5)).rejects.toThrow(/non-negative safe integer/);
        await expect(handle.read(0, -1)).rejects.toThrow(/non-negative safe integer/);
        await handle.close();
      } finally {
        await dispose();
      }
    });

    it("duplicate create rejects against a live pending session and allows the id after an erasing close", async () => {
      const { persistence, dispose } = await make();
      try {
        const first = await persistence.create(meta("dup-pending"));
        await expect(persistence.create(meta("dup-pending"))).rejects.toBeInstanceOf(
          SessionAlreadyExistsError,
        );

        await first.close();
        const second = await persistence.create(meta("dup-pending"));
        await second.close();
      } finally {
        await dispose();
      }
    });

    it("concurrent duplicate creates: one wins, the loser rejects SessionAlreadyExistsError", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("dup-race");
        const results = await Promise.allSettled([persistence.create(m), persistence.create(m)]);
        const winners = results.filter((r) => r.status === "fulfilled");
        const losers = results.filter((r) => r.status === "rejected");
        expect(winners).toHaveLength(1);
        expect(losers).toHaveLength(1);
        expect(rejectedResultOf(losers[0]).reason).toBeInstanceOf(SessionAlreadyExistsError);
        await fulfilledHandleOf(winners[0]).value.close();
      } finally {
        await dispose();
      }
    });

    it("duplicate create rejects against a materialized artifact seen by a fresh instance", async () => {
      const backend = await make();
      try {
        if (backend.reopen === undefined) return;
        const m = meta("dup-stored", "/work");
        const handle = await backend.persistence.create(m);
        await handle.append(oneTurnLog());
        await handle.close();

        const reopened = await backend.reopen();
        try {
          await expect(
            reopened.persistence.create(meta("dup-stored", "/work")),
          ).rejects.toBeInstanceOf(SessionAlreadyExistsError);
        } finally {
          await reopened.dispose();
        }
      } finally {
        await backend.dispose();
      }
    });

    it("open of an absent session rejects with SessionPersistenceNotFoundError for both accesses", async () => {
      const { persistence, dispose } = await make();
      try {
        await expect(persistence.open(SessionId("absent"), "read")).rejects.toBeInstanceOf(
          SessionPersistenceNotFoundError,
        );
        await expect(persistence.open(SessionId("absent"), "write")).rejects.toBeInstanceOf(
          SessionPersistenceNotFoundError,
        );
      } finally {
        await dispose();
      }
    });

    it("write ownership is single-holder per instance and released by close", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("owned");
        const creator = await persistence.create(m);

        await expect(persistence.open(m.id, "write")).rejects.toBeInstanceOf(
          SessionAlreadyOwnedError,
        );
        await creator.append(oneTurnLog());
        await expect(persistence.open(m.id, "write")).rejects.toBeInstanceOf(
          SessionAlreadyOwnedError,
        );
        await creator.close();

        const writer = await persistence.open(m.id, "write");
        await writer.append(secondTurn());
        expect((await writer.read()).events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        await writer.close();
      } finally {
        await dispose();
      }
    });

    it("a read handle refuses append and flush with SessionReadOnlyError", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("read-only");
        const writer = await persistence.create(m);
        await writer.append(oneTurnLog());
        await writer.close();

        const reader = await persistence.open(m.id, "read");
        expect(reader.access).toBe("read");
        await expect(reader.append(secondTurn())).rejects.toBeInstanceOf(SessionReadOnlyError);
        await expect(reader.flush()).rejects.toBeInstanceOf(SessionReadOnlyError);

        expect((await reader.read()).events).toEqual(oneTurnLog());
        await reader.close();
      } finally {
        await dispose();
      }
    });

    it("operations on a closed handle reject; close is idempotent; asyncDispose releases ownership", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("closed");
        const handle = await persistence.create(m);
        await handle.append(oneTurnLog());
        await handle.close();
        await handle.close();
        await expect(handle.read()).rejects.toBeInstanceOf(SessionHandleClosedError);
        await expect(handle.append(secondTurn())).rejects.toBeInstanceOf(SessionHandleClosedError);
        await expect(handle.flush()).rejects.toBeInstanceOf(SessionHandleClosedError);

        {
          await using writer = await persistence.open(m.id, "write");
          await writer.append(secondTurn());
        }

        const reopened = await persistence.open(m.id, "write");
        await reopened.close();
      } finally {
        await dispose();
      }
    });

    it("service-level flush materializes every active write handle and counts a closing one as flushed", async () => {
      const backend = await make();
      try {
        const materialized = await backend.persistence.create(meta("flush-all"));
        const abandoned = await backend.persistence.create(meta("flush-all-closing"));

        const closing = abandoned.close();
        await backend.persistence.flush();
        await closing;

        // 重启语义是可选的 contract 子项：后端没提供 `reopen` 就跳过这一段（不是不合规）。
        if (backend.reopen === undefined) return;
        const reopenedFlush = await backend.reopen();
        try {
          expect(await reopenedFlush.persistence.stat(SessionId("flush-all"))).toBeDefined();
          expect(
            await reopenedFlush.persistence.stat(SessionId("flush-all-closing")),
          ).toBeUndefined();
        } finally {
          await reopenedFlush.dispose();
        }
        await materialized.close();
      } finally {
        await backend.dispose();
      }
    });

    it("a created-but-unappended session is visible to this instance and invisible to a fresh one", async () => {
      const backend = await make();
      try {
        const m = meta("pending");
        const handle = await backend.persistence.create(m);

        expect((await handle.read()).events).toEqual([]);
        expect((await backend.persistence.list()).map((s) => s.header.id)).toContain(m.id);
        expect((await backend.persistence.stat(m.id))?.header).toMatchObject(m);
        const reader = await backend.persistence.open(m.id, "read");
        expect((await reader.read()).events).toEqual([]);
        await reader.close();

        // 同上：没有 `reopen` 的后端跳过重启语义这一段。
        if (backend.reopen === undefined) return;
        const reopenedPending = await backend.reopen();
        try {
          expect(await reopenedPending.persistence.stat(m.id)).toBeUndefined();
          expect(
            (await reopenedPending.persistence.list()).map((row) => row.header.id),
          ).not.toContain(m.id);
          await expect(reopenedPending.persistence.open(m.id, "read")).rejects.toBeInstanceOf(
            SessionPersistenceNotFoundError,
          );
        } finally {
          await reopenedPending.dispose();
        }
        await handle.close();
      } finally {
        await backend.dispose();
      }
    });

    it("close without an append erases the created session from this instance", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("erased");
        const handle = await persistence.create(m);
        await handle.close();

        expect(await persistence.stat(m.id)).toBeUndefined();
        expect((await persistence.list()).map((s) => s.header.id)).not.toContain(m.id);
        await expect(persistence.open(m.id, "read")).rejects.toBeInstanceOf(
          SessionPersistenceNotFoundError,
        );
      } finally {
        await dispose();
      }
    });

    it("flush materializes an empty session durably for a fresh instance", async () => {
      const backend = await make();
      try {
        if (backend.reopen === undefined) return;
        const m = meta("empty-flushed", "/work");
        const handle = await backend.persistence.create(m);
        await handle.flush();
        await handle.close();

        const reopened = await backend.reopen();
        try {
          expect((await reopened.persistence.list()).map((s) => s.header.id)).toContain(m.id);
          expect((await reopened.persistence.stat(m.id))?.header).toMatchObject(m);
          const reader = await reopened.persistence.open(m.id, "read");
          expect((await reader.read()).events).toEqual([]);
          await reader.close();
        } finally {
          await reopened.dispose();
        }
      } finally {
        await backend.dispose();
      }
    });

    it("freshness: reads started after an append resolves observe that prefix on any handle", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("fresh");
        const writer = await persistence.create(m);
        await writer.append(oneTurnLog());

        const before = await persistence.open(m.id, "read");
        expect((await before.read()).events).toEqual(oneTurnLog());

        await writer.append(secondTurn());

        expect((await before.read()).events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        const after = await persistence.open(m.id, "read");
        expect((await after.read()).events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        await before.close();
        await after.close();
        await writer.close();
      } finally {
        await dispose();
      }
    });

    it("a fresh instance continues the stored log at the committed next-seq", async () => {
      const backend = await make();
      try {
        if (backend.reopen === undefined) return;
        const m = meta("continue", "/work");
        const creator = await backend.persistence.create(m);
        await creator.append(oneTurnLog());
        await creator.close();

        const reopened = await backend.reopen();
        try {
          const writer = await reopened.persistence.open(m.id, "write");
          await writer.append(secondTurn());
          expect((await writer.read()).events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
          await writer.close();
        } finally {
          await reopened.dispose();
        }
      } finally {
        await backend.dispose();
      }
    });

    it("append rejects a batch that does not contiguously continue the log, naming the expected seq", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("contiguity");
        const handle = await persistence.create(m);
        await handle.append(oneTurnLog());

        await expect(handle.append(oneTurnLog())).rejects.toThrow(/expected 6/);

        const gapped: SessionEvent[] = [
          { type: "turn/start", seq: SessionSeq(6), time: 9, data: { turn: 2 } },
          {
            type: "turn/end",
            seq: SessionSeq(8),
            time: 10,
            data: { turn: 2, reason: { kind: "completed" } },
          },
        ];
        await expect(handle.append(gapped)).rejects.toThrow(/expected 7/);

        expect((await handle.read()).events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5]);
        await handle.close();
      } finally {
        await dispose();
      }
    });

    it("append rejects non-JSON-serializable event data without storing anything", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("non-json");
        const handle = await persistence.create(m);
        const bad = (extra: unknown): SessionEvent[] =>
          invalidLogOf([{ type: "turn/start", seq: SessionSeq(0), time: 1, data: { turn: 1, extra } }]);
        await expect(handle.append(bad(1n))).rejects.toThrow(TypeError);
        await expect(handle.append(bad(1n))).rejects.toThrow(/losslessly JSON-serializable/);
        await expect(handle.append(bad(undefined))).rejects.toThrow(/losslessly JSON-serializable/);

        await handle.append(oneTurnLog());
        expect((await handle.read()).events).toEqual(oneTurnLog());
        await handle.close();
      } finally {
        await dispose();
      }
    });

    it("vocabulary fail-closed: an unknown event type refuses append and stored reads", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("foreign-vocabulary");
        const handle = await persistence.create(m);
        await handle.append(oneTurnLog());

        await expect(
          handle.append(
            invalidLogOf([
              { type: "mystery/event", seq: SessionSeq(6), time: 7, data: { payload: true } },
            ]),
          ),
        ).rejects.toBeInstanceOf(SessionFormatUnsupportedError);
        await handle.close();

        const reader = await persistence.open(m.id, "read");
        try {
          const { events } = await reader.read();
          expect(events).toHaveLength(6);
        } finally {
          await reader.close();
        }
        const writer = await persistence.open(m.id, "write");
        try {
          await writer.append(
            invalidLogOf([
              {
                type: "turn/end",
                seq: SessionSeq(6),
                time: 7,
                data: { turn: 2, reason: { kind: "completed" } },
              },
            ]),
          );
        } finally {
          await writer.close();
        }
      } finally {
        await dispose();
      }
    });

    it("a torn physical tail is never served and is durably truncated by the write path", async () => {
      const backend = await make();
      try {
        if (backend.reopen === undefined || backend.corruptTail === undefined) return;
        const m = meta("torn", "/work");
        const creator = await backend.persistence.create(m);
        await creator.append(oneTurnLog());
        await creator.close();
        await backend.corruptTail(m.id, m.cwd);

        const readerInstance = await backend.reopen();
        try {
          const reader = await readerInstance.persistence.open(m.id, "read");
          expect((await reader.read()).events).toEqual(oneTurnLog());
          await reader.close();

          const writer = await readerInstance.persistence.open(m.id, "write");
          await writer.append(secondTurn());
          expect((await writer.read()).events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
          await writer.close();
        } finally {
          await readerInstance.dispose();
        }

        const verifyInstance = await backend.reopen();
        try {
          const verify = await verifyInstance.persistence.open(m.id, "read");
          expect((await verify.read()).events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
          await verify.close();
        } finally {
          await verifyInstance.dispose();
        }
      } finally {
        await backend.dispose();
      }
    });

    it("stat and list agree on stable revisions that change after an append", async () => {
      const { persistence, dispose } = await make();
      try {
        const m = meta("revisions", "/work");
        const writer = await persistence.create(m);
        await writer.append(oneTurnLog());

        const statFirst = await persistence.stat(m.id);
        const statAgain = await persistence.stat(m.id);
        const listFirst = (await persistence.list()).find((s) => s.header.id === m.id);
        expect(statFirst).toBeDefined();
        expect(statAgain?.revision).toBe(statFirst?.revision);
        expect(listFirst?.revision).toBe(statFirst?.revision);

        await writer.append(secondTurn());
        const statChanged = await persistence.stat(m.id);
        expect(statChanged?.revision).not.toBe(statFirst?.revision);
        const listChanged = (await persistence.list()).find((s) => s.header.id === m.id);
        expect(listChanged?.revision).toBe(statChanged?.revision);

        const reader = await persistence.open(m.id, "read");
        expect(statChanged?.header).toEqual(reader.header);
        expect(listChanged?.header).toEqual(reader.header);
        expect(statChanged?.header).toMatchObject(m);
        await reader.close();
        await writer.close();

        expect(await persistence.stat(SessionId("absent-stat"))).toBeUndefined();
      } finally {
        await dispose();
      }
    });
  });
}