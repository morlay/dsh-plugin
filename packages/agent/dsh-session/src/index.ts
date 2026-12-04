export * from "./contract/index.ts";
// 上游会话的门面在 `./contract`（`session-id.ts`）：包根只聚合契约与默认实现，
// 浏览器半要的值（`SessionId`）从 `./contract` 取，不从包根取。
// 上游会话的**运行期值与数据**（宿主值面）：`Session`（`Session.create(...)` 造只读视图的类）与
// `KNOWN_SESSION_EVENT_TYPES`（盘上 `type` 的已知集合，改用它校类型）。契约面只出形状，值在这里——
// 契约面两端共用，一条上游值边就把上游运行时拖进引它的每个消费方（判据 A / B）。
export { Session, KNOWN_SESSION_EVENT_TYPES } from "@deepseek-ai/dsh-session";

// 落盘格式与日志读写的**纯函数 / 目录实例**（宿主侧按文件名认第几代、把日志折成表层、修被打断的回合）：
// 只被宿主用（落盘读取、导出、查询实现），所以出在包根而不是契约面。
export {
  interruptedTurnClosers,
  snapshotSessionEvent,
} from "@deepseek-ai/dsh-session";
export { foldSurface } from "@deepseek-ai/dsh-session/surface";
export {
  parseSessionFormatLogFilename,
  sessionFormatLogFilename,
} from "@deepseek-ai/dsh-session-format";
export {
  createSessionFormatCatalogWithChildren,
  sessionFormatCatalog,
} from "@deepseek-ai/dsh-session-format-catalog";

// 查询面的**运行期值**（引擎 / 错误类 / 六个纯函数 / 窗口常量）：消费方是 RDB 查询实现与导出面（都在宿主侧）。
export {
  SESSION_QUERY_READ_WINDOW_MAX,
  SessionQueryError,
  buildSessionEventRecords,
  buildSessionEventSearchDocuments,
  extractSessionEventText,
  filterSessionEventDocuments,
  materializeSessionEventResultFilters,
  materializeSessionResultFilters,
} from "@deepseek-ai/dsh-session-query";
export { SessionQueryEngine } from "@deepseek-ai/dsh-session-query";
export { currentSurfaceEvents, traceEvent, traceSession } from "@deepseek-ai/dsh-session-query/src/tracing.ts";

// 会话域：核心（生命周期 / 投影 / 查询 / token 计量）的契约与默认实现都在根上——它们拆不开。
// **装配函数不在根上**：宿主面在 `./server`、浏览器面在 `./ui`（装配面只从这两个面取 `provideXxx`）。
// 两个子域各有出口、都不从这里导出：`./session-title`（独立能力）与 `./checkpoint-policy`（它依赖 agent，
// 放根会让会话核心反向依赖 agent）。
export * from "./session.service.ts";
export * from "./session-projection-store.service.ts";
export * from "./session-projection-cache.service.ts";
export * from "./session-query.service.ts";
export * from "./token-meter.service.ts";
// 事件统一放在 `Events` 命名空间下：不与服务混在同一个出口里，消费处一眼看出这是事件。
export * as Events from "./contract/events.ts";
export * from "./session-turn-outline.service.ts";
