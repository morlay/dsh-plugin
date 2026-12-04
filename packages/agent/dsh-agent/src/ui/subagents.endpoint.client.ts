// `SubagentsEndpoint` 的**客户端形态**：只消费、不实现。
//
// 挂载也归它自己（`onInit` 里 `$mount(remoteDescriptorsOf(SubagentsEndpoint))`）：`remote.subagents` 这个名字要发布出去，
// 我们自己的 `remote-session.ts` 就在等它（`remote.subagents is not mounted yet; await whenNamespace("subagents") first`）。
// 描述符从契约编译（与宿主侧 `registerRemoteGroup` 同一份声明），不 `$mount` 上游的 `TYPERT_REMOTE`。
//
// 转发走 `transport`（我们的组不经过上游 `remote` 的注册表）。
import { inject, type Context, type OnInit } from "@morlay/zephyr";
import { Remote, RemoteTransport } from "@morlay/zephyr-app/client";
import { RemoteClient, groupNameOf, remoteDescriptorsOf } from "@morlay/zephyr-app/remote";
import { SubagentsEndpoint } from "@morlay/dsh-agent/endpoint";

/**
 * 一个值得人读的失败文案（`catch` 到的值是 `unknown`）。
 * @param value - `catch` 到的值。
 * @returns 文案。
 */
function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
/** `subagents` 组的客户端契约实例。 */
@RemoteClient()
export class SubagentsEndpointClient extends SubagentsEndpoint implements OnInit {
  /** `remote.subagents` 这一面（发布给按名字读的消费方）。 */
  protected readonly remote = inject(Remote);

  /** 传输：转发走它。 */
  protected readonly transport = inject(RemoteTransport);

  /**
   * 挂上这一组的 descriptor：`remote.subagents` 由它发布。
   * @param ctx - 本行 ctx：disposer 挂在它上面。
   */
  async onInit(ctx: Context): Promise<void> {
    try {
      const dispose = await this.remote.$mount(remoteDescriptorsOf(SubagentsEndpoint));
      ctx.effect(() => dispose);
    } catch (error) {
      throw new Error(
        `挂载 remote.${groupNameOf(SubagentsEndpoint)} 失败：${messageOf(error)}`,
        {
          cause: error,
        },
      );
    }
  }
}