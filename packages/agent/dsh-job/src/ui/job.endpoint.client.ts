// `JobEndpoint` 的**客户端形态**：只消费、不实现。
//
// 挂载也归它自己（`onInit` 里 `$mount(remoteDescriptorsOf(JobEndpoint))`）：`remote.job` 这个名字要发布出去，
// 上游 `jobs-client` 行的 `inject` 里就写着它（删掉立刻报「既没交 deps、也不在 store 里的依赖：remote.job」）。
// 描述符从本包的 `@RemoteGroup` 契约编译（与宿主侧 `registerRemoteGroup` 同一份声明），不 `$mount`
// 上游的 `TYPERT_REMOTE`（那是上游控制器的声明）。
//
// 转发走 `transport`（我们的组不经过上游 `remote` 的注册表；见 `remote-on-host` 判据）。
import { inject, type Context, type OnInit } from "@morlay/zephyr";
import { Remote, RemoteTransport } from "@morlay/zephyr-app/client";
import { RemoteClient, groupNameOf, remoteDescriptorsOf } from "@morlay/zephyr-app/remote";
import { JobEndpoint } from "@morlay/dsh-job/endpoint";

/** `job` 组的客户端契约实例。 */
@RemoteClient()
export class JobEndpointClient extends JobEndpoint implements OnInit {
  /** `remote.job` 这一面（发布给按名字读的消费方）。 */
  protected readonly remote = inject(Remote);

  /** 传输：转发走它。 */
  protected readonly transport = inject(RemoteTransport);

  /**
   * 挂上这一组的 descriptor：`remote.job` 由它发布。
   * @param ctx - 本行 ctx：disposer 挂在它上面，卸载随行 fiber。
   */
  async onInit(ctx: Context): Promise<void> {
    try {
      const dispose = await this.remote.$mount(remoteDescriptorsOf(JobEndpoint));
      ctx.effect(() => dispose);
    } catch (error) {
      throw new Error(`挂载 remote.${groupNameOf(JobEndpoint)} 失败：${messageOf(error)}`, {
        cause: error,
      });
    }
  }
}

/**
 * 一段错误说明：`Error` 取 `message`，其余值原样转字符串（原对象留在 `cause` 上）。
 * @param error - 抛出来的东西。
 * @returns 可读的一行。
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
