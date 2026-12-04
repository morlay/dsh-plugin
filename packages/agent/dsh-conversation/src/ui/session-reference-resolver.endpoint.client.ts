// `SessionReferenceEndpoint` 的**客户端形态**：只消费、不实现。
//
// 挂载也归它自己（`onInit` 里 `$mount(remoteDescriptorsOf(SessionReferenceEndpoint))`）：
// `remote.sessionReferenceResolver` 这个名字要发布出去——**上游 `ui-reference` 按名字读它**
// （`ctx.remote.sessionReferenceResolver.candidates(...)`，缺了就是那个 TypeError 的来源）。
//
// 转发走 `transport`（我们的组不经过上游 `remote` 的注册表）。
import { inject, type Context, type OnInit } from "@morlay/zephyr";
import { Remote, RemoteTransport } from "@morlay/zephyr-app/client";
import { RemoteClient, groupNameOf, remoteDescriptorsOf } from "@morlay/zephyr-app/remote";
import { SessionReferenceEndpoint } from "@morlay/dsh-conversation/endpoint";
import { errorMessageOf } from "./error-message.ts";

/** `sessionReferenceResolver` 组的客户端契约实例。 */
@RemoteClient()
export class SessionReferenceEndpointClient extends SessionReferenceEndpoint implements OnInit {
  /** `remote.sessionReferenceResolver` 这一面（发布给按名字读的上游消费方）。 */
  protected readonly remote = inject(Remote);

  /** 传输：转发走它。 */
  protected readonly transport = inject(RemoteTransport);

  /**
   * 挂上这一组的 descriptor：`remote.sessionReferenceResolver` 由它发布。
   * @param ctx - 本行 ctx：disposer 挂在它上面。
   */
  async onInit(ctx: Context): Promise<void> {
    try {
      const dispose = await this.remote.$mount(remoteDescriptorsOf(SessionReferenceEndpoint));
      ctx.effect(() => dispose);
    } catch (error) {
      throw new Error(
        `挂载 remote.${groupNameOf(SessionReferenceEndpoint)} 失败：${errorMessageOf(error)}`,
        { cause: error },
      );
    }
  }
}
