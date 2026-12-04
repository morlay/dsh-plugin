// 冷会话观察缓存：按 (持久化实例身份, revision) 命中；租约 pin 住的条目不会被淘汰。
//
// 观测与点观测都在这里（它们共用同一份切面与租约）；查询行只负责把日志读给它。
// `Session` 是运行期类（`Session.create`），home 在包根（宿主值面）。
import { Session } from "@morlay/dsh-session";
import {
  SessionLogOffset,
  SessionSeq,
  type ProjectionSnapshot,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionObservation,
  type SessionObservationOptions,
  type SessionProjectionCache,
} from "@morlay/dsh-session/contract";
import { SessionProjectionStore, SessionStore } from "@morlay/dsh-session";
import { SessionQueryError } from "@morlay/dsh-session";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import type { SessionPersistenceRevision } from "@morlay/dsh-session-persistence/contract";

/**
 * 冷会话观察缓存的一条：同一 `(持久化实例身份, revision)` 的切面可重用。
 *
 * 条目持一份已经校验过的日志（以及按需建好的 detached Session，投影折叠在它上面做）；
 * 有租约 pin 住（`refs > 0`）的条目不淘汰——租约期间切面必须一直有效，哪怕更新的 revision 已经落库。
 */
interface PreparedEntry {
  readonly persistenceIdentity: symbol;
  readonly revision: SessionPersistenceRevision;
  readonly header: SessionHeader;
  readonly inheritedEventCount: SessionLogOffset;
  readonly events: readonly SessionEvent[];
  // 压缩起点（有段才有）：detached Session 从这里构造。
  readonly baseSeq?: SessionLogOffset;
  // 按需建：只要 header / 游标 / 事件、不要投影的消费方不必付一次全量折叠。
  session?: Session;
  refs: number;
}

/** 观测缓存要的端口：读日志与刷盘是查询行的能力，缓存只管切面与租约。 */
export interface ObserveCacheDeps {
  persistence(): SessionPersistence;
  sessions(): SessionStore;
  projections(): SessionProjectionStore | undefined;
  /**
   * 投影检查点缓存（`sessionProjectionCache` 那一行）。窗口读没有可折叠的 Session，投影只能从它这里取
   * 检查点行；没装或没有该会话的行时，窗口给不出投影，读退回整段（慢但正确）。
   */
  projectionCache(): SessionProjectionCache | undefined;
  cacheSize(): number;
  flushLive(id: SessionId): Promise<void>;
  loadLog(
    id: SessionId,
    signal?: AbortSignal,
  ): Promise<{
    header: SessionHeader;
    inheritedEventCount: SessionLogOffset;
    events: readonly SessionEvent[];
    // 压缩段的读起点：有段时 detached Session 从压缩点构造（无段不传，行为与今天一致）。
    baseSeq?: SessionLogOffset;
  }>;
  // 一段 seq 窗口（`fromSeq` 含、`toSeq` 不含）：窗口观察只读这一段，不读整段日志。
  loadLogWindow(
    id: SessionId,
    window: {
      readonly fromSeq?: number;
      readonly toSeq?: number;
      readonly floor?: 'estimate' | 'segment';
    },
    signal?: AbortSignal,
  ): Promise<{
    header: SessionHeader;
    inheritedEventCount: SessionLogOffset;
    persistedEventCount: SessionLogOffset;
    events: readonly SessionEvent[];
    // 实际读的起点与"抬升来自压缩段"标记（见 `windowFloorAuthoritative`）。
    fromSeq: SessionLogOffset;
    floorRaisedBySegment: boolean;
  }>;
}

function notFound(sessionId: SessionId): SessionQueryError {
  return new SessionQueryError(
    "session " + String(sessionId) + " not found",
    "SESSION_QUERY_SESSION_NOT_FOUND",
  );
}

/**
 * 观测缓存：点观测与点观测（inspect）共用同一份切面与租约。
 * @param deps - 读日志 / 刷盘 / 容量。
 * @returns 观测方法（查询行转发）。
 */
export function createObserveCache(deps: ObserveCacheDeps) {
  const cache = new Map<SessionId, PreparedEntry>();

  /**
   * 点观测：一个不可变的切面 + 可再租借的租约（`retain`），用完 `Symbol.dispose` 归还。
   *
   * 切面按 `(persistenceIdentity, revision)` 缓存：同一个 revision 再来一次不重读日志（也不重做校验回放）；
   * 租约 `retain` 时 `refs++`，有租约的条目不会被淘汰——租约活着切面就一直有效。
   */
  async function observeSession(
    sessionId: SessionId,
    options: SessionObservationOptions = {},
  ): Promise<SessionObservation> {
    const { signal, projectionMode = "all", window } = options;
    signal?.throwIfAborted();
    // live 也走库读：先排空 live 缓冲，再按落盘 revision 取切面（理由见 `设计 20261109-会话查询直读RDB读面`）。
    await deps.flushLive(sessionId);
    signal?.throwIfAborted();
    const live = deps.sessions().get(sessionId) !== undefined;
    const snapshot = await deps
      .persistence()
      .stat(sessionId, signal === undefined ? undefined : { signal });
    if (snapshot === undefined) throw notFound(sessionId);
    // 窗口观察走自己的路：不进缓存、不建 detached Session、不折投影（见 windowLease）；要投影时
    // 只读检查点行（`projectionMode: "cache"`），那是零 I/O 的视图。
    // 前提是后端能便宜地给出存储末端（`eventCount`）：给不出就退回整段读——窗口读的游标要靠它，
    // 而"窗口读与全量读报同一个切面末端"这条比"省几行"重要。
    if (window !== undefined && snapshot.eventCount !== undefined) {
      // 窗口读没有可折叠的 Session：`cache` 直接回检查点行（零 I/O，`asOfSeq` 可能旧、值不会错）。
      // 没有行时窗口给不出投影，落下去走整段读——那里会照常折叠。
      const cached =
        projectionMode === "cache"
          ? deps.projectionCache()?.cachedSnapshot(snapshot.header)
          : undefined;
      if (projectionMode !== "cache" || cached !== undefined) {
        return await windowLease(
          sessionId,
          snapshot.revision,
          snapshot.eventCount,
          window,
          signal,
          cached,
        );
      }
    }
    let entry = cachedEntry(deps.persistence().identity, sessionId, snapshot.revision);
    if (entry === undefined) {
      const loaded = await deps.loadLog(sessionId, signal);
      signal?.throwIfAborted();
      entry = {
        persistenceIdentity: deps.persistence().identity,
        revision: snapshot.revision,
        header: loaded.header,
        inheritedEventCount: loaded.inheritedEventCount,
        events: Object.freeze([...loaded.events]),
        ...(loaded.baseSeq === undefined ? {} : { baseSeq: loaded.baseSeq }),
        refs: 0,
      };
      storePrepared(sessionId, entry);
    }
    const projectionStore = deps.projections();
    const projections =
      projectionMode === "none" || projectionStore === undefined
        ? undefined
        : projectionStore.snapshot(sessionOf(entry));
    return leaseOn(sessionId, entry, live, projections);
  }


  /**
   * 窗口观察：只读 `window` 那一段（`fromSeq` 含、`toSeq` 不含），**不进缓存、不建 detached Session、
   * 不折投影**。消费方要的是"一页日志"，给它一份完整切面等于把整段日志读回来——而窗口的切面本来就
   * 不能当完整切面复用（同一 revision 下不同窗口各是一份）。
   * @param sessionId - 会话身份。
   * @param revision - 这次读看到的落库 revision（租约上如实带出）。
   * @param eventCount - 库里的逻辑事件数（`stat` 给的存储末端）。
   * @param window - seq 窗口。
   * @param signal - 取消信号。
   * @param projections - 这个窗口的投影基线（检查点行），调用方要投影且缓存里有行时才有。
   * @returns 只覆盖该窗口的租约。
   */
  async function windowLease(
    sessionId: SessionId,
    revision: SessionPersistenceRevision,
    eventCount: number,
    window: { readonly fromSeq?: number; readonly toSeq?: number },
    signal: AbortSignal | undefined,
    projections: ProjectionSnapshot | undefined,
  ): Promise<SessionObservation> {
    const loaded = await deps.loadLogWindow(sessionId, window, signal);
    signal?.throwIfAborted();
    const from = loaded.fromSeq;
    // 窗口事件的数组与元素都冻结：租约是只读切面，消费方不该改写它。
    const events = Object.freeze([...loaded.events]);
    // 游标是**日志 head**（不是窗口末条）：这样窗口读与全量读报同一个切面末端，翻页才逐字段可比。
    const cursor = eventCount > 0 ? SessionSeq(eventCount - 1) : -1;
    const lease = (): SessionObservation => ({
      source: "prepared",
      header: structuredClone(loaded.header),
      inheritedEventCount: loaded.inheritedEventCount,
      persistedEventCount: loaded.persistedEventCount,
      events,
      cursor,
      revision,
      ...(projections === undefined ? {} : { projections }),
      windowFromSeq: from,
      // 地板是压缩段抬的 → 权威边界：段之前没有可读的行，翻页停在这里就是"没有更早的了"。
      ...loaded.floorRaisedBySegment ? { windowFloorAuthoritative: true } : {},
      retain: lease,
      [Symbol.dispose]: () => undefined,
    });
    return lease();
  }

  // 条目上的 detached Session 按需建：投影折叠要它，只读 header / 游标的消费方不必付这份代价。
  function sessionOf(entry: PreparedEntry): Session {
    entry.session ??= Session.create(
      entry.header.id,
      // 有压缩段：只回放压缩点之后的日志（`baseSeq` 告诉 Session 这段的 `seed[0]` 是哪个绝对 seq）。
      entry.baseSeq === undefined ? entry.events : entry.events.slice(entry.baseSeq),
      entry.header,
      entry.inheritedEventCount,
      // 第五个参数是消息解释器：日志里有 `image/offload` 这类投影事件时，缺它构造就抛裸 Error。
      // 解释器的唯一 home 是会话存储的注册表（插件注册在它上面），这里照抄给 detached 会话。
      deps.sessions().messageProjections,
      // 第六位：压缩起点（无段时 undefined → 默认 0）。
      entry.baseSeq,
    );
    return entry.session;
  }

  // 命中同一 `(持久化实例身份, revision)` 才算命中；命中一次就移到队尾（LRU）。
  function cachedEntry(
    persistenceIdentity: symbol,
    sessionId: SessionId,
    revision: SessionPersistenceRevision,
  ): PreparedEntry | undefined {
    const cached = cache.get(sessionId);
    if (
      cached === undefined ||
      cached.persistenceIdentity !== persistenceIdentity ||
      cached.revision !== revision
    ) {
      return undefined;
    }
    cache.delete(sessionId);
    cache.set(sessionId, cached);
    return cached;
  }

  // 写入（或替换旧 revision 的条目）后按容量淘汰；旧条目只从表里摘掉，活着的租约自己握着它。
  function storePrepared(sessionId: SessionId, entry: PreparedEntry): void {
    cache.delete(sessionId);
    cache.set(sessionId, entry);
    evictPastCapacity(entry);
  }

  // 淘汰最旧的未 pin 条目；租约归还导致 refs 归零时也走一次，否则被 pin 满的缓存会一直超预算。
  function evictPastCapacity(keep?: PreparedEntry): void {
    const capacity = Math.max(1, deps.cacheSize());
    if (cache.size <= capacity) return;
    for (const [id, candidate] of cache) {
      if (candidate === keep || candidate.refs > 0) continue;
      cache.delete(id);
      if (cache.size <= capacity) return;
    }
  }

  // 一份租约：每次租借 `refs + 1`，归还到 0 时才有资格被淘汰。
  function leaseOn(
    sessionId: SessionId,
    entry: PreparedEntry,
    live: boolean,
    projections: SessionObservation["projections"],
  ): SessionObservation {
    entry.refs += 1;
    const lease = (): SessionObservation => {
      let disposed = false;
      return {
        source: live ? "live" : "prepared",
        header: structuredClone(entry.header),
        inheritedEventCount: entry.inheritedEventCount,
        events: entry.events,
        cursor: SessionSeq(entry.events.at(-1)?.seq ?? -1),
        revision: entry.revision,
        ...(projections === undefined ? {} : { projections }),
        retain: () => {
          if (disposed) throw new Error(`session observation "${String(sessionId)}" is disposed`);
          entry.refs += 1;
          return lease();
        },
        [Symbol.dispose]: () => {
          if (disposed) return;
          disposed = true;
          entry.refs -= 1;
          if (entry.refs === 0) evictPastCapacity();
        },
      };
    };
    return lease();
  }

  // 探针：当前为该会话准备好的 detached Session（还没建就 undefined，**不触发加载**）。
  // 与 `persistence.backend` 同类：测试与诊断用，不进生产消费面。
  function preparedSessionOf(sessionId: SessionId): Session | undefined {
    return cache.get(sessionId)?.session;
  }

  return { observeSession, preparedSessionOf };
}
