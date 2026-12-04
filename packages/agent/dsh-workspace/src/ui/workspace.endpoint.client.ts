// `WorkspaceEndpoint` 的**客户端形态**：只消费、不实现。
//
// 方法体全部自己写（不像 `session` 组只写两条流），因为**结果封装**也在 face 上：
// `@RemoteClient()` 生成的转发走 `remote.invoke('<组>/<方法>', { request: 第一个实参 })`
// （`zephyr-app/src/remote/decorators.ts` 的 `defineForwarder`），而 `invoke` 把宿主结果**原样**
// 透传；上游 `ClientWorkspaceModel` 按 `result.ok` 解，只有 `$mount` 之后的 `remote.workspace`
// 调用面会包 `RemoteResult`。`follow` 还要逐帧句柄、`initializeDefault` 的实参是取消信号而不是
// `request`——这两条 `invoke` 也给不了。
//
// 组名的 home 是契约上的 `@RemoteGroup({ name })`：这里从契约读（`remoteGroupNameOf`），不另写一份字符串。
//
// `remote` 字段在这里显式声明：契约类不继承 `RemoteClientBase`（那个基类带 `inject(Remote)`，
// 而契约被宿主侧共用，宿主没有 `Remote` 这个服务）。
import type { WorkspaceRemote } from "@deepseek-ai/dsh-api-workspace-controller/client";
import { inject, type Context, type OnInit } from "@morlay/zephyr";
import { Remote, RemoteTransport } from "@morlay/zephyr-app/client";
import { remoteNamespaceOf } from "@morlay/zephyr-app/client/remote";
import { RemoteClient, groupNameOf, remoteDescriptorsOf } from "@morlay/zephyr-app/remote";
import { WorkspaceEndpoint } from "@morlay/dsh-workspace/endpoint";

/** `workspace` 组的客户端契约实例（`ClientWorkspaceModel` 的 `remote` 参数就是它）。 */
@RemoteClient()
export class WorkspaceEndpointClient extends WorkspaceEndpoint implements OnInit {
  /** 调用面的来源：`remote.<组名>` 由 `Remote` 按 descriptor 回落，本类不持有上游实例。 */
  protected readonly remote = inject(Remote);

  /** 传输：转发走它（我们的组不注册进上游 `remote`）。 */
  protected readonly transport = inject(RemoteTransport);

  /**
   * 挂上这一组的 descriptor：客户端形态**自己挂自己那一组**，不另开 binding / mount 行。
   *
   * 描述符从本包的 `@RemoteGroup` 契约编译（与宿主侧 `registerRemoteGroup` 同一份声明）：
   * 不 `$mount` 上游的 `TYPERT_REMOTE`——那是**上游控制器**的声明，不是我们的 wire 契约。
   * @param ctx - 本行 ctx：disposer 挂在它上面，卸载随行 fiber。
   */
  async onInit(ctx: Context): Promise<void> {
    try {
      const dispose = await this.remote.$mount(remoteDescriptorsOf(WorkspaceEndpoint));
      ctx.effect(() => dispose);
    } catch (error) {
      throw new Error(`挂载 remote.${this.groupName()} 失败：${messageOf(error)}`, {
        cause: error,
      });
    }
  }

  /**
   * 这一组的组名（wire 上的 `workspace`）。
   *
   * 消费方要按名字等这一组挂上时用它（`remote.whenNamespace(client.name)`），不手抄字符串。
   * @returns wire 上的组名。
   */
  get name(): string {
    return this.groupName();
  }

  // 一元方法用 `async`：缺面时报的是 **rejection** 而不是同步抛出（调用方按上游的返回类型等 Promise）。

  // 流式方法同步返回逐帧面（上游 `RemoteStreamHandle`：`AsyncIterable` + `send` / `end` / `dispose`）。

  override follow(
    ...args: Parameters<WorkspaceRemote["follow"]>
  ): ReturnType<WorkspaceRemote["follow"]> {
    return this.face().follow(...args);
  }

  /**
   * `remote.<组名>` 的调用面。
   *
   * 缺了**不静默**：没挂上就抛在调用处，不漂成上游内部的 `Cannot read properties of undefined`。
   * @returns 这一组的方法面（与上游 `WorkspaceRemote` 同形）。
   */
  private face(): WorkspaceRemote {
    // `remote.<组名>` 交回的是 `Record<string, unknown>`（我们这一组的 descriptor 生成的调用面）：
    // 按「整面都是方法」收窄成上游面，缺了在下面抛。
    const face = remoteNamespaceOf(this.remote, this.groupName());
    if (!isWorkspaceRemote(face)) {
      throw new Error(
        `remote.${this.groupName()} 还没有挂载（或方法面不完整）：等 remote.whenNamespace("${this.groupName()}") 之后再调用`,
      );
    }
    return face;
  }

  /**
   * 这一组挂上之后的调用面（`remote.<组名>`）。
   *
   * 上游 `ClientWorkspaceModel` 的构造参数就是它（`WorkspaceRemote`）：`onInit` 的 `$mount` 之后才有，
   * 所以取用方要先等这一行的 `onInit`（`inject` 就是那条依赖边）。
   * @returns 与上游同形的调用面。
   */
  get remoteFace(): WorkspaceRemote {
    return this.face();
  }

  /**
   * 组名。唯一 home 是契约上的 `@RemoteGroup({ name })`——这里从契约读，不另写一份字符串。
   * @returns wire 上的组名（`workspace`）。
   */
  private groupName(): string {
    return groupNameOf(this.constructor);
  }
}

/**
 * 一组的调用面是不是本包契约那一份。
 *
 * `WorkspaceRemote` 是这一组的方法表：判据是**整面都是方法**（缺一个方法就会在调用处炸，而缺哪个
 * 只有运行期知道）；空面也算缺——`$mount` 之前读到的就是它。
 * @param value - `remoteNamespaceOf` 的读数。
 * @returns 是这一面为 `true`。
 */
function isWorkspaceRemote(value: unknown): value is WorkspaceRemote {
  if (typeof value !== "object" || value === null) return false;
  const methods = Object.values(value);
  return methods.length > 0 && methods.every((method) => typeof method === "function");
}

/**
 * 一段错误说明：`Error` 取 `message`，其余值原样转字符串。
 * @param error - 抛出来的东西。
 * @returns 可读的一行。
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
