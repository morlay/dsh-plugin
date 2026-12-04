// 会话日志的**写面词汇**（上游 `@deepseek-ai/dsh-session`）：表层事件类型。
//
// `SurfaceEventType` 给持久化落库时判「这条事件有没有 surfaceOp」；两个纯函数（`interruptedTurnClosers` /
// `snapshotSessionEvent`，修复与导出用）在包根（宿主值面）——它们只被宿主侧用。
/** 有表层语义的事件类型（`surfaceOp` 只出现在这些事件上）。 */
export type { SurfaceEventType } from "@deepseek-ai/dsh-session";
