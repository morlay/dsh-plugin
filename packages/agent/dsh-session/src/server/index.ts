// session 的**宿主半**（`@morlay/dsh-session/server`）：宿主面的装配函数 + wire 端点实现。
//
// 装配面只从这里取 `provideXxx`（host 侧）；浏览器半在 `./ui`，契约与默认实现在包根。
export { provideSession } from "./session.provide.ts";

export * from "./session-projection.registry.ts";
export * from "./session-store.plugin.ts";

// 会话宿主的行实现（host 侧；root 不再导出，浏览器半取不到它们）。
export { provideSessionProjection } from "./session-projection.provide.ts";
export { provideSessionProjectionCache } from "./session-projection-cache.provide.ts";
export { provideSessionQuerySqlite } from "./session-query.provide.ts";
export { provideTokenMeter } from "./token-meter.provide.ts";
export { provideSessionsHost } from "./sessions-host.provide.ts";

// 会话身份的两个值在**契约面**自声明（`contract/session-identity.contract.ts`）：这里反向转出，
// 宿主侧的老入口（`@morlay/dsh-session/server`）名字不变，而那个上游 index 不再被拖进来。
export { SESSION_FORMAT_VERSION, SessionLogOffset } from "../contract/session-identity.contract.ts";
// `skills` 端点的宿主服务类（上游 `dsh-api-session-controller` 的 `SessionSkillCatalog`）：会话域是那一面
// 的本地承载者，宿主值面（`/server`）转出它；`dsh-conversation` 的包根按这个名字交出去。
export { SessionSkillCatalog } from "@deepseek-ai/dsh-api-session-controller";
// `session` 组端点的宿主实现类（上游 `SessionController`）：`fromCordis` 要的是**真类**，所以出在宿主值面。
export { default as SessionControllerPlugin } from "@deepseek-ai/dsh-api-session-controller";
export { SessionStatsDefault } from "./session-stats.service.ts";
export { TokenMeter } from "@deepseek-ai/dsh-token-meter";
