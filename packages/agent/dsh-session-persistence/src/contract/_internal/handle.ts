// 落盘**句柄与失败**的词汇（上游 `@deepseek-ai/dsh-session-persistence`）。
//
// 实现（jsonl / RDB）要抛同一批错误、收同一批 Options；两者都是两端共用面的一部分。
export type {
  SessionAccess,
  SessionHandleAppendOptions,
  SessionHandleFlushOptions,
  SessionHandleReadOptions,
  SessionHandleReadResult,
  SessionPersistenceCreateOptions,
  SessionPersistenceListOptions,
  SessionPersistenceOpenOptions,
  SessionPersistenceStatOptions,
} from "@deepseek-ai/dsh-session-persistence";

// 五个错误类（`instanceof` 分派）与三个落盘纯函数（header / 批次 / 连续性）是**运行期值**，在包根：
// 契约面只出类型——这一面两端共用，一条上游值边就把上游运行时拖进浏览器半。
