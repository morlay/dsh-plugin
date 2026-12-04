// 老库的压缩段回填：按已有 `compaction/summary` 事件补段（顺序串 parent），无 compaction 的会话不建段。
//
// 与写路径同一个口径：一条 summary 就是一次压缩的终点，`f_start_seq` = 上一段 endSeq + 1（首段 0），
// 同时把区间内的桥接行盖上段号。跑在迁移事务里（结构与账本同一个事务），幂等靠 `insertIgnore`。
import { E, type Database } from "@morlay/zephyr-rdb";
import { events, sessionEvents, sessionSegments } from "../entities/index.ts";

/**
 * 按库里现有的 `compaction/summary` 事件回填压缩段。
 * @param database - 迁移事务的执行面。
 * @returns 建出的段数（0 = 这个库没有压缩过，读路径保持原样）。
 */
export async function backfillSegments(database: Database): Promise<number> {
  const links = sessionEvents.table(database);
  const eventsTable = events.table(database);
  const marks: Array<{ sessionId: string; seq: number; time: number }> = [];
  for await (const row of links
    .select({
      sessionId: links.f_session_id,
      seq: links.f_sequence,
      time: eventsTable.f_created_at,
    })
    .join(events, E.eq(eventsTable.f_event_id, links.f_event_id))
    .where(E.eq(eventsTable.f_type, "compaction/summary"))
    .orderBy(links.f_session_id)
    .orderBy(links.f_sequence)) {
    marks.push({ sessionId: row.sessionId, seq: row.seq, time: Number(row.time) });
  }
  const segments = sessionSegments.table(database);
  let created = 0;
  let current: string | undefined;
  let segmentId = -1;
  let endSeq = -1;
  for (const mark of marks) {
    if (mark.sessionId !== current) {
      current = mark.sessionId;
      segmentId = -1;
      endSeq = -1;
    }
    segmentId += 1;
    const startSeq = endSeq + 1;
    await segments.insertIgnore(
      {
        f_session_id: mark.sessionId,
        f_segment_id: segmentId,
        f_start_seq: startSeq,
        f_end_seq: mark.seq,
        f_parent_segment: segmentId === 0 ? null : segmentId - 1,
        f_created_at: mark.time,
      },
      ["f_session_id", "f_segment_id"],
    );
    await links.update(
      { f_segment_id: segmentId },
      E.and(
        E.eq(links.f_session_id, mark.sessionId),
        E.between(links.f_sequence, startSeq, mark.seq),
        E.isNull(links.f_segment_id),
      ),
    );
    endSeq = mark.seq;
    created += 1;
  }
  return created;
}
