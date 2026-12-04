// `LlmEndpoint` 的**客户端形态**：只消费、不实现。
//
// 挂载也归它自己（`onInit` 里 `$mount(TYPERT_REMOTE)`）：`remote.llm` 这个名字要发布出去，
// 上游设置页（`ui-settings-models` 的 `inject: ['remote.llm']`）就在等它。
//
// **上游那份 remote 令牌的依赖只写在这里**，一眼可见：它不进 `@morlay/dsh-agent/endpoint` 那个两端共用的
// barrel——否则引 barrel 的客户端（比如只做 subagents 转发的那个）会被迫拉上 llm 的 zod 表。
// 挂的也是上游那份 descriptor（宿主侧实现就是上游 `LlmRuntime` 的行），与 `dsh-session` 的
// `session-endpoint.client.ts` 同一做法：契约只管组名与类型，不再编译第二份 descriptor。
import { TYPERT_REMOTE } from "@deepseek-ai/dsh-llm/remote";
import { inject, type Context, type OnInit } from "@morlay/zephyr";
import { Remote, RemoteTransport } from "@morlay/zephyr-app/client";
import { RemoteClient, groupNameOf } from "@morlay/zephyr-app/remote";
import { LlmEndpoint } from "@morlay/dsh-agent/endpoint";

/**
 * 一个值得人读的失败文案（`catch` 到的值是 `unknown`）。
 * @param value - `catch` 到的值。
 * @returns 文案。
 */
function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/** `llm` 组的客户端契约实例。 */
@RemoteClient()
export class LlmEndpointClient extends LlmEndpoint implements OnInit {
  /** `remote.llm` 这一面（发布给按名字读的上游消费方）。 */
  protected readonly remote = inject(Remote);

  /** 传输：契约方法转发走它。 */
  protected readonly transport = inject(RemoteTransport);

  /**
   * 挂上这一组的 descriptor：`remote.llm` 由它发布。
   * @param ctx - 本行 ctx：disposer 挂在它上面。
   */
  async onInit(ctx: Context): Promise<void> {
    try {
      const dispose = await this.remote.$mount(TYPERT_REMOTE);
      ctx.effect(() => dispose);
    } catch (error) {
      throw new Error(`挂载 remote.${groupNameOf(LlmEndpoint)} 失败：${messageOf(error)}`, {
        cause: error,
      });
    }
  }
}