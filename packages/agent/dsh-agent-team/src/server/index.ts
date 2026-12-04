// agent-team 的**宿主半**（`@morlay/dsh-agent-team/server`）：团队服务 + 它那套工具行，外加装配函数。
export { TeamServiceDefault } from "./agent-teams.endpoint.ts";
export { ToolAgentTeam } from "./team.service.ts";
export { provideAgentTeam } from "./agent-team.provide.ts";
