import type { Database } from "@morlay/zephyr-rdb";
import {
  and,
  E,
  eq,
  gte,
  isNull,
  like,
  lt,
  notInSubquery,
  or,
  type Condition,
  type ExprOperand,
} from "@morlay/zephyr-rdb";
import type { EventRow, ReadModel, SegmentRow, SessionRow } from "../backend.ts";
import { events, sessionEvents, sessionSegments, sessions } from "../entities/index.ts";

export type { ReadModel };

export function createReadModel(database: Database): ReadModel {
  const sessionsTable = sessions.table(database);
  const eventsTable = events.table(database);
  const links = sessionEvents.table(database);
  const segments = sessionSegments.table(database);

  const columns = {
    session: {
      id: sessionsTable.f_session_id,
      cwd: sessionsTable.f_cwd,
      createdAt: sessionsTable.f_created_at,
      parent: sessionsTable.f_parent_session,
    },
    event: {
      seq: links.f_sequence,
      type: eventsTable.f_type,
      time: eventsTable.f_created_at,
      segment: links.f_segment_id,
      surface: links.f_surface_op,
    },
  };

  return {
    columns,

    async getSession(id) {
      for await (const row of sessionsTable.select().where(eq(sessionsTable.f_session_id, id))) {
        return sessionRowOf(row);
      }
      return undefined;
    },

    async getEventRows(id, fromSequence, toSequence) {
      const rows: EventRow[] = [];
      // 窗口：`fromSequence` 含、`toSequence` 不含（`handle.read` 的范围读靠它只反序列化那几行）。
      const condition = and(
        eq(links.f_session_id, id),
        fromSequence === undefined ? E.always() : gte(links.f_sequence, fromSequence),
        toSequence === undefined ? E.always() : lt(links.f_sequence, toSequence),
      );
      for await (const row of links
        .select({
          fEventId: links.f_event_id,
          fSequence: links.f_sequence,
          fType: eventsTable.f_type,
          fKind: eventsTable.f_kind,
          fRole: eventsTable.f_role,
          fName: eventsTable.f_name,
          fActionId: eventsTable.f_action_id,
          fCreatedAt: eventsTable.f_created_at,
          fData: eventsTable.f_data,
          fSurfaceOp: links.f_surface_op,
        })
        .join(events, eq(eventsTable.f_event_id, links.f_event_id))
        .where(condition)
        .orderBy("f_sequence")) {
        rows.push(eventRowOf(row));
      }
      return rows;
    },

    async getEventTypeAt(id, sequence) {
      for await (const row of links
        .select({ fType: eventsTable.f_type })
        .join(events, eq(eventsTable.f_event_id, links.f_event_id))
        .where(and(eq(links.f_session_id, id), eq(links.f_sequence, sequence)))
        .limit(1)) {
        return row.fType;
      }
      return undefined;
    },

    async getEventTypesBefore(id, beforeSequence, limit) {
      const rows: Array<Pick<EventRow, "fSequence" | "fType">> = [];
      for await (const row of links
        .select({ fSequence: links.f_sequence, fType: eventsTable.f_type })
        .join(events, eq(eventsTable.f_event_id, links.f_event_id))
        .where(and(eq(links.f_session_id, id), lt(links.f_sequence, beforeSequence)))
        .orderBy("f_sequence", "desc")
        .limit(limit)) {
        rows.push({ fSequence: row.fSequence, fType: row.fType });
      }
      return rows;
    },

    async selectSessionRows(condition) {
      const rows: SessionRow[] = [];
      const query = sessionsTable.select();
      const scoped = condition === undefined ? query : query.where(condition);
      for await (const row of scoped) rows.push(sessionRowOf(row));
      return rows;
    },

    async selectEventRows(id, condition) {
      const rows: EventRow[] = [];
      for await (const row of links
        .select({
          fEventId: links.f_event_id,
          fSequence: links.f_sequence,
          fType: eventsTable.f_type,
          fKind: eventsTable.f_kind,
          fRole: eventsTable.f_role,
          fName: eventsTable.f_name,
          fActionId: eventsTable.f_action_id,
          fCreatedAt: eventsTable.f_created_at,
          fData: eventsTable.f_data,
          fSurfaceOp: links.f_surface_op,
        })
        .join(events, eq(eventsTable.f_event_id, links.f_event_id))
        .where(and(eq(links.f_session_id, id), condition ?? E.always()))
        .orderBy("f_sequence")) {
        rows.push(eventRowOf(row));
      }
      return rows;
    },

    async selectEventMetas(id, condition) {
      const rows: Array<{ seq: number; type: string; time: number; surfaceOp: string | null }> = [];
      for await (const row of links
        .select({
          fSequence: links.f_sequence,
          fType: eventsTable.f_type,
          fCreatedAt: eventsTable.f_created_at,
          fSurfaceOp: links.f_surface_op,
        })
        .join(events, eq(eventsTable.f_event_id, links.f_event_id))
        .where(and(eq(links.f_session_id, id), condition ?? E.always()))
        .orderBy("f_sequence")) {
        rows.push({
          seq: row.fSequence,
          type: row.fType,
          time: Number(row.fCreatedAt),
          surfaceOp: row.fSurfaceOp ?? null,
        });
      }
      return rows;
    },

    async listSegments(id) {
      const rows: SegmentRow[] = [];
      for await (const row of segments
        .select({
          fSegmentId: segments.f_segment_id,
          fStartSeq: segments.f_start_seq,
          fEndSeq: segments.f_end_seq,
          fParentSegment: segments.f_parent_segment,
        })
        .where(eq(segments.f_session_id, id))
        .orderBy("f_segment_id")) {
        rows.push({
          fSegmentId: row.fSegmentId,
          fStartSeq: row.fStartSeq,
          fEndSeq: row.fEndSeq,
          fParentSegment: row.fParentSegment === null ? null : row.fParentSegment,
        });
      }
      return rows;
    },

    async hasSurfaceReplace(id) {
      // replace 的桥接列是 {"op":"replace",…} 的 JSON；append 是字符串 "append"。
      for await (const row of links
        .select({ fSequence: links.f_sequence })
        .where(and(eq(links.f_session_id, id), like(links.f_surface_op, '%"op":"replace"%')))
        .limit(1)) {
        void row;
        return true;
      }
      return false;
    },

    async listSessions() {
      const rows: SessionRow[] = [];
      for await (const row of sessionsTable.select()) rows.push(sessionRowOf(row));
      return rows;
    },

    async listOrphanSubagentSessions() {
      const ids: string[] = [];
      for await (const row of sessionsTable
        .select({ id: sessionsTable.f_session_id })
        .where(
          and(
            eq(sessionsTable.f_origin, "subagent"),
            or(
              isNull(sessionsTable.f_parent_session),
              notInSubquery(
                sessionsTable.f_parent_session,
                sessionsTable.select({ id: sessionsTable.f_session_id }).toFragment(),
              ),
            ),
          ),
        )) {
        ids.push(row.id);
      }
      return ids;
    },
  };
}

/** `f_last_event_at` 的「只增不减」（两方言同一份表达式，值走绑定）。 */
export function lastEventAtExpr(value: number): ExprOperand<number> {
  return E.maxOf(E.column("f_last_event_at"), value);
}

/** header 的「变了才写」条件：逐列 `IS DISTINCT FROM` 的 OR（值全部走绑定参数）。 */
export function headerChangedCondition(
  header: Readonly<Record<string, string | number | null>>,
): Condition {
  return E.or(
    ...Object.entries(header).map(([name, value]) =>
      E.isDistinctFrom(E.column(name, "t_sessions"), value),
    ),
  );
}

/**
 * 事件行的数值列统一收回 number：`f_created_at` 在表定义里是 `bigint`（rdbkit 读回 BigInt），
 * 事件坐标与毫秒时间都在安全整数范围内。
 */
function eventRowOf(row: {
  fEventId: string;
  fSequence: number | bigint;
  fType: string;
  fKind: string;
  fRole: string;
  fName: string;
  fActionId: string;
  fCreatedAt: number | bigint;
  fData: string;
  fSurfaceOp: string | null;
}): EventRow {
  return {
    fEventId: row.fEventId,
    fSequence: Number(row.fSequence),
    fType: row.fType,
    fKind: row.fKind,
    fRole: row.fRole,
    fName: row.fName,
    fActionId: row.fActionId,
    fCreatedAt: Number(row.fCreatedAt),
    fData: row.fData,
    fSurfaceOp: row.fSurfaceOp,
  };
}

// 可空文本列：SQLite 给 `string | null`，别的形状（不该出现）一律当没有。
function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** 列名原样 → 会话行的 camelCase（列名由表定义固定，这里是唯一一处映射）。 */
export function sessionRowOf(row: Record<string, unknown>): SessionRow {
  return {
    fSessionId: String(row["f_session_id"]),
    fHeadEventId: String(row["f_head_event_id"]),
    fHeadSequence: Number(row["f_head_sequence"]),
    fVersion: Number(row["f_version"]),
    fCreatedAt: Number(row["f_created_at"]),
    fCwd: textOrNull(row["f_cwd"]),
    fParentSession: textOrNull(row["f_parent_session"]),
    fSeedLength: row["f_seed_length"] === null ? null : Number(row["f_seed_length"]),
    fOrigin: textOrNull(row["f_origin"]),
    fDelegationDepth: row["f_delegation_depth"] === null ? null : Number(row["f_delegation_depth"]),
    fAgentPreset: textOrNull(row["f_agent_preset"]),
    fIncarnation: String(row["f_incarnation"]),
    fRevision: Number(row["f_revision"]),
    fArchivedAt: row["f_archived_at"] === null ? null : Number(row["f_archived_at"]),
    fPinnedSeq: row["f_pinned_seq"] === null ? null : Number(row["f_pinned_seq"]),
    fLastEventAt: row["f_last_event_at"] === null ? null : Number(row["f_last_event_at"]),
  };
}
