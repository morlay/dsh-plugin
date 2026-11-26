// `sessionAdmin` 组的客户端形态：只消费、不实现。
import { SessionAdminEndpoint } from "@morlay/session-rdb/endpoint";
import { inject } from "@morlay/zephyr";
import { RemoteTransport } from "@morlay/zephyr-app/client";
import { RemoteClient } from "@morlay/zephyr-app/remote";

@RemoteClient()
export class SessionAdminEndpointClient extends SessionAdminEndpoint {
  /** 传输：转发走它（我们的组不注册进上游 `remote`）。 */
  protected readonly transport = inject(RemoteTransport);
}
