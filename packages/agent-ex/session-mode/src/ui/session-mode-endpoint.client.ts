// `sessionMode` 组的**客户端形态**：只消费、不实现。
//
// `@RemoteClient()` 注册成 provider 并给契约里声明的每个方法生成转发。组名从契约继承，这里不写。
//
// **不挂载**（没有 `onInit` + `$mount`）：这是我们**自己的组**，不是上游组的成员。
// 上游的 `remote` 是「上游组的注册表」——注册进去要求 typert 描述符、要给直通 codec、还得避开它
// `RemoteNamespaceService` 原型链上的保留名（`remove` 撞过，已改名 `removeMode`）。
// 判据见 `dsh-bundle/dsh-session-mode-profile/src/__tests__/remote-on-host.spec.ts`。
import { inject } from "@morlay/zephyr";
import { RemoteTransport } from "@morlay/zephyr-app/client";
import { RemoteClient } from "@morlay/zephyr-app/remote";
import { SessionModeEndpoint } from "../endpoint/session-mode-endpoint.ts";

/** `sessionMode` 组的客户端契约实例。 */
@RemoteClient()
export class SessionModeEndpointClient extends SessionModeEndpoint {

  /** 传输：转发走它（我们的组不注册进上游 `remote`）。 */
  protected readonly transport = inject(RemoteTransport);
}
