// 会话**表层**的词汇（上游 `@deepseek-ai/dsh-session` 的 `surface` 面）：带 `surfaceOp` 的事件。
// 折叠函数 `foldSurface` 在包根（宿主值面）：它只被宿主侧的查询与导出用。
/** 带表层操作的事件（`surfaceOp` / `sourceEventSeqs` 只出现在它们上）。 */
export type { SurfaceEvent } from "@deepseek-ai/dsh-session";
