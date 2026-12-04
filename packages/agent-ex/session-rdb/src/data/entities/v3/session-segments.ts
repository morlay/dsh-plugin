import { defineTable } from "@morlay/zephyr-rdb";

// 压缩段：一次 compaction 一段，只记区间与来源。
//
// 段是**读边界，不是容器**：事件仍只有 `t_events` 一份，段表只回答"哪一段已经被压缩、读的时候可以整段跳过"。
// 段只在 `compaction/summary` 处登记（一次压缩一段），`f_parent_segment` 指回被这次压缩覆盖的前一段，
// 形成链；没有 compaction 的会话没有段（读路径与现在逐字节一致）。
export const sessionSegments = defineTable({
  name: "t_session_segments",
  columns: {
    f_session_id: {
      type: "text",
      notNull: true,
      references: { table: "t_sessions", column: "f_session_id", onDelete: "cascade" },
    },
    // 会话内单调，从 0 起。
    f_segment_id: { type: "integer", notNull: true },
    f_start_seq: { type: "integer", notNull: true },
    f_end_seq: { type: "integer", notNull: true },
    // 被这次压缩覆盖的前一段；第一段为 null。
    f_parent_segment: { type: "integer" },
    f_created_at: { type: "bigint", notNull: true, default: 0 },
  },
  uniques: { uq_session_segments_segment: { columns: ["f_session_id", "f_segment_id"] } },
});
