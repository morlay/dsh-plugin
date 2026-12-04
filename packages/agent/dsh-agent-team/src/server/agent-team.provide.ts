import { provide } from "@morlay/zephyr";
import { TeamServiceDefault } from "./agent-teams.endpoint.ts";
import { ToolAgentTeam } from "./team.service.ts";

// 顺序即依赖：工具行按 `agentTeams` 判断成员身份，服务行必须在前。
//
// `agentTeams` 这组的 descriptor 写在服务行的 `@RemoteGroup` 上（由装载入口统一读）：浏览器半的
// `ui-agent-team` 按名字读 `remote.agentTeams`，它自己 `$mount` 同一份上游模块。
export const provideAgentTeam = provide([TeamServiceDefault, ToolAgentTeam]);
