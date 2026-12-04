// `TerminalEndpoint` 的**客户端形态**：只消费、不实现。
//
// 方法体一个都不写：`@RemoteClient()` 的 `defineForwarder` **先走 `face()`**（`$mount` 之后的
// `remote.<组名>` 调用面：按 descriptor 拼命名参数、流式方法直接给 `RemoteStreamHandle`），所以
// 多参、流式都不需要手写转发；`face()` 没挂上时它抛在调用处（不回落 unary `invoke`，否则错点会漂到
// `this.remote.x is not a function`）。
//
// 挂载也归它自己（`onInit` 里 `$mount(remoteDescriptorsOf(TerminalEndpoint))`）：浏览器里没有全局的
// remotes 装载（`provideClientModules` 只在宿主装），每个域挂自己那份。少了这一步 `remote.terminal`
// 永远是 `undefined`，右栏终端打开就炸在调用处。
//
// `remote` 字段在这里显式声明：契约类不继承 `RemoteClientBase`（那个基类带 `inject(Remote)`，
// 而契约被宿主侧共用，宿主没有 `Remote` 这个服务）。
import { inject, type Context, type OnInit } from "@morlay/zephyr";
import { Remote, RemoteTransport } from "@morlay/zephyr-app/client";
import { remoteNamespaceOf } from "@morlay/zephyr-app/client/remote";
import { RemoteClient, groupNameOf, remoteDescriptorsOf } from "@morlay/zephyr-app/remote";
import { TerminalEndpoint } from "@morlay/dsh-shell/endpoint";


/** `terminal` 组的客户端契约实例（`ClientTerminals` 的 `remote` 参数就是它）。 */
@RemoteClient()
export class TerminalEndpointClient extends TerminalEndpoint implements OnInit {
  /** 调用面的来源：`remote.<组名>` 由 `Remote` 按 descriptor 回落，本类不持有上游实例。 */
  protected readonly remote = inject(Remote);

  /** 传输：转发走它（我们的组不注册进上游 `remote`）。 */
  protected readonly transport = inject(RemoteTransport);

  /**
   * 挂上这一组的 descriptor：客户端形态**自己挂自己那一组**，不另开 binding / mount 行。
   * @param ctx - 本行 ctx：disposer 挂在它上面，卸载随行 fiber。
   */
  async onInit(ctx: Context): Promise<void> {
    try {
      const dispose = await this.remote.$mount(remoteDescriptorsOf(TerminalEndpoint));
      ctx.effect(() => dispose);
    } catch (error) {
      throw new Error(`挂载 remote.${this.groupName()} 失败：${messageOf(error)}`, {
        cause: error,
      });
    }
  }

  /**
   * 这一组的面挂上没有（本行 `onInit` 的 `$mount` 之后才有）。
   *
   * 这是**装配判据的读口**：消费方（与用例）靠它确认「这一面真的挂上了」，而不是等到调用时
   * 才在下游炸成 `Cannot read properties of undefined`。
   * @returns 有面时 `true`。
   */
  get mounted(): boolean {
    return remoteNamespaceOf(this.remote, this.groupName()) !== undefined;
  }

  /**
   * 组名。唯一 home 是契约上的 `@RemoteGroup({ name })`——这里从契约读，不另写一份字符串。
   * @returns wire 上的组名（`terminal`）。
   */
  private groupName(): string {
    return groupNameOf(this.constructor);
  }
}


/**
 * 一段错误说明：`Error` 取 `message`，其余值原样转字符串。
 * @param error - 抛出来的东西。
 * @returns 可读的一行。
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
