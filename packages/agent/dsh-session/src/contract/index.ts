// session 域的契约面（`@morlay/dsh-session/contract`）：进程内的端口，不涉及 remote。
export * from "./session-format.contract.ts";
export * from "./session-log.contract.ts";
export * from "./session-surface.contract.ts";
export * from "./session-projection-value.contract.ts";
export * from "./session-projection-cache.contract.ts";
export * from "./session-projection-store.contract.ts";
export * from "./session-query.contract.ts";
// 查询轨迹的三个函数（`traceEvent` / `traceSession` / `currentSurfaceEvents`）是运行期值，在包根（宿主值面）。
export * from "./session-workspace.contract.ts";
// 会话身份的品牌词汇（`SessionId` / `SessionSeq` / `SessionLogOffset` / 格式版本）：自声明在契约面，
// 两个出口（`/contract` 与 `/endpoint`）都转出它，消费方零改动。
export * from "./session-identity.contract.ts";
// 上游 api 层的**会话端点面**（`@deepseek-ai/dsh-api-session-controller`）：本仓的唯一承载者是会话域。
// `skills` 与 `conversation` 两个域要这几个形状/服务时从这里取（类型走这一面，宿主服务类走 `/server`），
// 不直连上游——「谁负责那个上游面」只该有一处答案。
export type {
  SessionFileReferences,
  SessionSkillCatalog,
} from "@deepseek-ai/dsh-api-session-controller";
export type { default as SessionControllerPlugin } from "@deepseek-ai/dsh-api-session-controller";
export type { SkillEntry, SkillListRequest, SkillListValue } from "@deepseek-ai/dsh-api-session-controller/types";
export * from "./session.contract.ts";
// 事件 `type`/`data` 的成对改写（读路径与编辑编排共用）：与 `SessionEventMap` 同一个 home。
export { withEventType } from "./events.ts";
export * from "./token-meter.contract.ts";
