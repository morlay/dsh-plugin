// `agentTeams` 组的**宿主行**：上游 `TeamService`（服务名 `agentTeams`）经 `fromCordis` 接管。
//
// 上游是 experimental 包，我们不 fork——直接 `fromCordis` 接管，换实现时只改这一处。
// `TeamService` 是 cordis `Service` 子类（`super(ctx, 'agentTeams')`），由这一行 `mount` 时 `new` 出来。
//
// 文件名跟着组名走（判据守「组名 → 三个面的文件名」这条映射）：组是 `agentTeams`，所以这一份叫
// `agent-teams.endpoint.ts`。工具行（`ToolAgentTeam`）与清单留在 `team.service.ts` / `agent-team.provide.ts`。
//
// 组名从契约继承（`@RemoteGroup()` 不写名字）：`fromCordis` 的第一参就是契约，令牌与组名都从它来。
import { TeamService } from "@deepseek-ai/dsh-agent-team";
import { AgentDirectory } from "@morlay/dsh-agent";
import { SubagentRegistry } from "@morlay/dsh-agent";
import { SessionProjectionStore, SessionStore } from "@morlay/dsh-session";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import { Injectable, inject, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { RemoteGroup } from "@morlay/zephyr-app/remote";
import { AgentTeamsEndpoint } from "@morlay/dsh-agent-team/endpoint";

/**
 * `agentTeams` 服务：上游 `TeamService` 经 `fromCordis` 接管。
 *
 * 五件依赖都由装配面显式交进去（`mount` 的 deps）：上游按 `this.ctx.<name>` 严格读，
 * 名字对不上时读到 `undefined` 然后在运行期炸。
 */
@RemoteGroup()
@Injectable()
export class TeamServiceDefault extends fromCordis(AgentTeamsEndpoint, TeamService) {
  private readonly agents = inject(AgentDirectory);

  private readonly sessions = inject(SessionStore);

  private readonly persistence = inject(SessionPersistence);

  private readonly projections = inject(SessionProjectionStore);

  private readonly subagents = inject(SubagentRegistry);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, {
      agents: this.agents,
      sessions: this.sessions,
      sessionPersistence: this.persistence,
      sessionProjections: this.projections,
      subagents: this.subagents,
    });
  }
}