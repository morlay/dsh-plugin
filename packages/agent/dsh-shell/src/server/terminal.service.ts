// `terminal` 组的**宿主实现**：契约 `TerminalEndpoint` 的实现（上游 `TerminalController` 经 `fromCordis` 接管）。
//
// 归 `server/`：三层表第 44 行说 `server/` 放「host 侧实现：`extends <Endpoint>` 的实现 + 端点服务」。
// 后缀是 `.service.ts`——与本包的 `shell-env.service.ts` / `subprocess.service.ts` 一致（能力服务的后缀）。
//
// 真实形态（别被「契约」二字误导）：契约只给组名与方法面，**没有** descriptor；本行也**不**读任何
// `loadTypertRemote`。执行面走上游自己的 SRC 标记（`typertRemote` + `@Remote` 方法表），不经过本仓的
// 入口服务；浏览器侧的 API 面归 `ui/terminal.endpoint.client.ts` 的 `$mount`。
import { TerminalController } from "@deepseek-ai/dsh-api-terminal-controller";
import { Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { TerminalEndpoint } from "@morlay/dsh-shell/endpoint";

/**
 * `terminal` 组的宿主实现：上游 `TerminalController` 经 `fromCordis` 接管。
 *
 * 第一参是端点契约（`TerminalEndpoint`）：`fromCordis` 的第一参决定这一行的**令牌**
 * （`tokenMetaOf` 的名字 → `zephyr-terminal-endpoint`），而 `super(ctx, 'terminalController', …)`
 * 发布的服务名由上游自己定；`mount()` 的返回值就是上游实例。实测两种第一参都能取到上游那 5 个方法，
 * 且本包没有 `inject(TerminalDefault)` 的消费方——所以保留端点契约作为第一参是对的（契约有宿主）。
 *
 * 上游按 `static inject` 读 `subprocess` / `sandboxPolicy` / `workingDirectory` / `typert`——
 * 都在这条链上，所以整行直装，不重写任何行为。
 */
@Injectable()
export class TerminalDefault extends fromCordis(TerminalEndpoint, TerminalController) {
  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx);
  }
}