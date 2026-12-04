// handle 模型契约（上游 SessionPersistence）：创建 / 打开 / 快照 / 日志读取与已存储 revision。
//
// 门面（admin/store.ts）只装配与转发，实现都在这里；端口见 ./store-ports.ts。
import {
  SessionId as toSessionId,
  SessionLogOffset,
  type SessionHeader,
  type SessionId,
} from "@morlay/dsh-session/contract";
import {
  SessionAlreadyExistsError,
  SessionPersistenceNotFoundError,
  materializeCreateHeader,
  validateStoredEvents,
} from "@morlay/dsh-session-persistence";
import type {
  SessionAccess,
  SessionHandle,
  SessionPersistenceCreateOptions,
  SessionPersistenceListOptions,
  SessionPersistenceOpenOptions,
  SessionPersistenceSnapshot,
  SessionPersistenceStatOptions,
} from "@morlay/dsh-session-persistence/contract";
import { RdbSessionHandle } from "./handles.ts";
import { repairReadView } from "./read-view/index.ts";
import { rowToMeta } from "./log/rows.ts";
import type { StorePorts } from "./store-ports.ts";

/**
 * handle 模型：创建、打开、快照、日志读取与已存储 revision。
 * @param deps - 数据面端口。
 * @returns 契约方法（门面逐个转发）。
 */
export function createHandleModel(deps: StorePorts) {
  return {
    async create(
      header: SessionHeader,
      options?: SessionPersistenceCreateOptions,
    ): Promise<SessionHandle> {
      options?.signal?.throwIfAborted();
      const snapshot = materializeCreateHeader(header);
      if (snapshot.isSeeded && options?.inheritedEventCount === undefined) {
        throw new TypeError("seeded session metadata requires an inherited event count");
      }
      const inheritedEventCount = SessionLogOffset(options?.inheritedEventCount ?? 0);
      if (!snapshot.isSeeded && inheritedEventCount !== 0) {
        throw new TypeError("unseeded session metadata inherited event count must be 0");
      }
      await deps.ready();
      options?.signal?.throwIfAborted();
      if (
        deps.tracker.hasPending(snapshot.id) ||
        (await deps.backend().reads.getSession(snapshot.id)) !== undefined
      ) {
        throw new SessionAlreadyExistsError(snapshot.id);
      }
      deps.tracker.registerCreated(snapshot, inheritedEventCount);
      const handle = deps.tracker.adopt(
        new RdbSessionHandle(deps.host(), snapshot.id, snapshot, "write", {
          cursor: 0,
          materialized: false,
          inheritedEventCount,
        }),
      );
      // 上游把 fork 的历史前缀交在 `create` 里（`parentSource.events`），并据此推进它那边的 `storedCount`；
      // 不把它落库，声明就与存储对不上：后续 append 按「前 N 条已存」跳过，句柄 cursor 却还停在 0。
      // 本后端选**复制**（写自己的事件行）；共享父会话前缀那条路（省空间）没启用，需要时再加。
      const inherited = options?.parentSource?.events;
      if (inherited !== undefined && inherited.length > 0) {
        try {
          await handle.append([...inherited]);
        } catch (error: unknown) {
          await handle.close().catch(() => undefined);
          throw error;
        }
      }
      return handle;
    },

    async open(
      id: SessionId,
      access: SessionAccess,
      options?: SessionPersistenceOpenOptions,
    ): Promise<SessionHandle> {
      options?.signal?.throwIfAborted();
      await deps.ready();
      options?.signal?.throwIfAborted();
      const pending = deps.tracker.pendingOf(id);
      if (access === "read") {
        if (pending !== undefined) {
          return deps.tracker.adopt(
            new RdbSessionHandle(deps.host(), id, pending.header, "read", {
              cursor: 0,
              materialized: false,
              inheritedEventCount: pending.inheritedEventCount,
            }),
          );
        }
        // **惰性 open**（契约面行为变更，见 `RdbSessionHandle.read` 的 JSDoc）：读句柄不再为了"知道
        // cursor"而整段读一次——会话行里就有 head 与 seed 长度。校验与读视图修复挪到第一次**整段**
        // `read()`：窗口读不该为整段校验付钱。
        const row = await deps.backend().reads.getSession(id);
        if (row === undefined) throw new SessionPersistenceNotFoundError(id);
        const head = row.fHeadSequence;
        if (Number.isSafeInteger(head) && head >= -1) {
          return deps.tracker.adopt(
            new RdbSessionHandle(deps.host(), id, rowToMeta(row), "read", {
              cursor: head + 1,
              materialized: true,
              inheritedEventCount: SessionLogOffset(row.fSeedLength ?? 0),
            }),
          );
        }
        // 兜底：会话行没有可用的 head（老库 / 异常行）→ 退回旧行为，open 时读整段（含校验）。
        const log = await deps.readPath().readLog(id, {}, options?.signal);
        if (log === undefined) throw new SessionPersistenceNotFoundError(id);
        repairReadView(log.events);
        validateStoredEvents(log.meta, log.events);
        return deps.tracker.adopt(
          new RdbSessionHandle(deps.host(), id, log.meta, "read", {
            cursor: log.events.length,
            materialized: true,
            inheritedEventCount: SessionLogOffset(log.inheritedEventCount),
          }),
        );
      }
      deps.tracker.claimWrite(id);
      try {
        if (pending !== undefined) {
          return deps.tracker.adopt(
            new RdbSessionHandle(deps.host(), id, pending.header, "write", {
              cursor: pending.cursor,
              materialized: false,
              inheritedEventCount: pending.inheritedEventCount,
            }),
          );
        }
        const log = await deps.readPath().readLog(id, {}, options?.signal);
        if (log === undefined) throw new SessionPersistenceNotFoundError(id);
        repairReadView(log.events);
        validateStoredEvents(log.meta, log.events);
        if (log.migrated && log.events.length !== log.storedCount) {
          await deps.writePath().rewriteMigratedLog(id, log);
        }
        deps.writeGuard.confirmHead(id, log.events.at(-1)?.seq ?? -1);
        return deps.tracker.adopt(
          new RdbSessionHandle(deps.host(), id, log.meta, "write", {
            cursor: log.events.length,
            materialized: true,
            inheritedEventCount: SessionLogOffset(log.inheritedEventCount),
            ...(log.tornFrom === undefined ? {} : { tornTruncateTo: log.tornFrom }),
          }),
        );
      } catch (error: unknown) {
        deps.tracker.releaseClaim(id);
        throw error;
      }
    },

    async stat(
      id: SessionId,
      options?: SessionPersistenceStatOptions,
    ): Promise<SessionPersistenceSnapshot | undefined> {
      options?.signal?.throwIfAborted();
      await deps.ready();
      options?.signal?.throwIfAborted();
      const pending = deps.tracker.pendingOf(id);
      // 还没落库的会话没有存储末端（也没有行）：`eventCount` 缺省，消费方据此退回整段读。
      if (pending !== undefined) return { header: pending.header, revision: pending.revision };
      const row = await deps.backend().reads.getSession(id);
      if (row === undefined) return undefined;
      return {
        header: rowToMeta(row),
        revision: deps.revisionOf(row),
        // 逻辑事件数：会话行里就有 head 指针（`f_head_sequence`），不必再 count 一次事件行。
        eventCount: row.fHeadSequence + 1,
      };
    },

    async list(
      options?: SessionPersistenceListOptions,
    ): Promise<readonly SessionPersistenceSnapshot[]> {
      const signal = options?.signal;
      const snapshots: SessionPersistenceSnapshot[] = [];
      const listed = new Set<SessionId>();
      for (const [id, pending] of deps.tracker.pendingEntries()) {
        snapshots.push({ header: pending.header, revision: pending.revision });
        listed.add(id);
      }
      signal?.throwIfAborted();
      await deps.ready();
      signal?.throwIfAborted();
      for (const row of await deps.backend().reads.listSessions()) {
        if (listed.has(toSessionId(row.fSessionId))) continue;
        snapshots.push({ header: rowToMeta(row), revision: deps.revisionOf(row) });
      }
      return snapshots;
    },

    // 会话行 → header + 继承前缀长度：只读会话行，不读日志（load 会把整段事件拉回来）。
    async headerOf(
      id: string,
      signal?: AbortSignal,
    ): Promise<{ header: SessionHeader; inheritedEventCount: number } | undefined> {
      signal?.throwIfAborted();
      await deps.ready();
      signal?.throwIfAborted();
      const row = await deps.backend().reads.getSession(id);
      if (row === undefined) return undefined;
      return { header: rowToMeta(row), inheritedEventCount: row.fSeedLength ?? 0 };
    },

    // 快照列表（含继承前缀账目）：源 spec 的 branch 用例比对 fork 前后的前缀。
    listSnapshots(signal?: AbortSignal) {
      return deps.readPath().listSnapshots(signal);
    },

    // 已存储的 revision：源 spec 的 branch 用例断言 rewind 之后 revision 变了。
    readStoredRevision(id: SessionId, signal?: AbortSignal) {
      return deps.readPath().readStoredRevision(id, signal);
    },
  };
}
