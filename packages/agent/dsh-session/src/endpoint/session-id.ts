// 会话身份的**两端共用面**：品牌铸造函数与上游会话类型。
//
// 住 `./endpoint` 而不是包根或单独的 `contract` 面：浏览器半（`./ui`）也要 `SessionId()`，
// 而包根聚合了 host 实现（`*.host.ts` / `*.service.ts`），引包根会把 node-only 运行时拖进浏览器；
// 两端共用的声明只有 `endpoint` 与 `ui` 两个出口，不额外开 `contract`。
//
// 铸造本身自声明在契约面（`contract/session-identity.contract.ts`）：这一面两端共用，一条上游值边就把
// 上游运行时拖进浏览器闭包（判据 A / B）；`endpoint → contract` 是面矩阵允许的那条边，这里反向转出。
export type { SessionEvent, SessionHeader } from "@deepseek-ai/dsh-session/types";
export { SessionId, isSessionId } from "@morlay/dsh-session/contract";
