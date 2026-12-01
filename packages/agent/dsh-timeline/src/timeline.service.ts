// 上游 timeline（实验包）的宿主半：任务树 / 进度条 / 定时报告。
//
// 只做装配行：上游 `inject` 的六个名字按名字交进 `mount` 的 deps（我们的令牌就是同名契约），
// 于是内核能给这一行排出依赖边（拓扑序）、缺谁在装配期点名。配置走上游 `Config` 的 schema 默认值
// （`fromCordis` 拿 `{}` 过一遍 schema），本行不加 `configure`。
//
// 这一行不发布服务：它的产出全是副作用（工具 / 命令 / 投影 / 报告 / 提示），所以没有契约令牌。
import * as TimelinePlugin from "@deepseek-ai/dsh-timeline";
import { inject, Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { AgentDirectory, Llm, SystemPrompt, ToolRegistry } from "@morlay/dsh-agent";
import { SessionProjectionStore, SessionStore } from "@morlay/dsh-session";

/** timeline 的宿主半行。 */
@Injectable()
export class TimelineDefault extends fromCordis(TimelinePlugin) {
  private readonly agents = inject(AgentDirectory);

  private readonly sessions = inject(SessionStore);

  private readonly projections = inject(SessionProjectionStore);

  private readonly tools = inject(ToolRegistry);

  private readonly llm = inject(Llm);

  private readonly systemPrompt = inject(SystemPrompt);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, {
      agents: this.agents,
      sessions: this.sessions,
      sessionProjections: this.projections,
      tools: this.tools,
      llm: this.llm,
      systemPrompt: this.systemPrompt,
    });
  }
}
