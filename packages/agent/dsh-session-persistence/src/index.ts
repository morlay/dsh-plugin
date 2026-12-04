// 会话持久化：契约 + 落盘实现 + 装配模块。
export * from "./contract/index.ts";
export * from "./session-persistence.service.ts";
export * from "./session-persistence.provide.ts";

// 与本包契约同名的上游符号：显式导出本包的，覆盖上游那份（TS 显式优先，运行时也只出我们的契约）。
export { SessionPersistence } from "./contract/session-persistence.contract.ts";

// 包根**不**转出上游的整份导出：只显式列出宿主侧要用的那几个运行期值（**宿主值面**）。
// 契约面（`./contract`）只出类型与抽象类投影——那里的一条上游值边会把上游运行时拖进引契约面的每个
// 消费方（含浏览器半）。
//
// 为什么这些是值：五个错误类（`instanceof` 分派）、版本品牌 `SessionPersistenceRevision`（铸造函数）、
// 三个落盘纯函数（header / 批次 / 连续性，落盘口径要两端同一套）。
export {
  SessionAlreadyExistsError,
  SessionAlreadyOwnedError,
  SessionHandleClosedError,
  SessionPersistenceNotFoundError,
  SessionPersistenceRevision,
  SessionReadOnlyError,
  assertContiguous,
  materializeAppendBatch,
  materializeCreateHeader,
  validateStoredEvents,
} from "@deepseek-ai/dsh-session-persistence";
export * from "./jsonl.service.ts";
