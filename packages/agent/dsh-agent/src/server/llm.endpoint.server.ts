// `llm` 组的**宿主面**：上游 `@deepseek-ai/dsh-llm` 的 `LlmRuntime` 本身就是 remote controller
// （`lib/typert.host.ts` 的 `namespace: 'llm'`，三个 `@Remote` 方法都在它上面），实例由 `LlmDefault`
// 直装并发布成 `llm` 服务——**所以这里没有转发实现，也不自己再声明一份契约**。
//
// 这一行只补宿主侧的**登记**那一步，与 `dsh-shell` 的 `TerminalDefault` 同一个理由：端点描述要在服务端
// 登记（`MuxServer` 靠 `typert.remotes.get(endpoint)?.mode` 判一个端点是不是流式），而 gateway 的 source
// 扫描在第一次 remote 调用时就冻结（`srcClaims ??= …`）、本行又排在 gateway 之后装，所以必须显式登记。
import { TYPERT_REMOTE } from "@deepseek-ai/dsh-llm/remote";
import { inject, Injectable, type OnInit } from "@morlay/zephyr";
import { Typert } from "@morlay/zephyr-app";

/** `llm` 组的宿主面：只登记上游 controller 的 remote descriptor。 */
@Injectable()
export class LlmEndpointDefault implements OnInit {
  private readonly typert = inject(Typert);

  onInit(): void {
    this.typert.remotes.register(TYPERT_REMOTE);
  }
}
