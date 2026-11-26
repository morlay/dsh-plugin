// `sessionEditor` 组的**客户端形态**：只消费、不实现。
//
// `@RemoteClient()` 给契约里声明的每个方法生成转发（走 `remote.invoke`，不依赖 descriptor）；
// 组名从契约继承，这里不写。
import { SessionEditorEndpoint } from "@morlay/session-rdb/endpoint";
import { inject } from "@morlay/zephyr";
import { RemoteTransport } from "@morlay/zephyr-app/client";
import { RemoteClient } from "@morlay/zephyr-app/remote";

@RemoteClient()
export class SessionEditorEndpointClient extends SessionEditorEndpoint {
  /** 传输：转发走它（我们的组不注册进上游 `remote`）。 */
  protected readonly transport = inject(RemoteTransport);
}
