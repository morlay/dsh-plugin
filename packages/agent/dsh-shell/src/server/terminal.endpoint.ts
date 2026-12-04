// `terminal` 组的**端点 wire 登记行**：只把上游那份调用描述交给网关，不 mount 任何上游类。
//
// 与 `TerminalDefault`（`terminal.service.ts`）是两件事：那边「装上游能力」，这边「告诉网关这一组
// 端点长什么样」。分开的先例是本包上游的 `dsh-agent/src/server/llm.endpoint.server.ts`——同样的理由、
// 同样只做 `typert.remotes.register(...)` 一件事。
//
// 为什么要显式登记：`MuxServer` 靠 `typert.remotes.get(endpoint)?.mode` 判断一个端点是不是流式，没登记
// 就按 unary 调，`terminal/attach` 会得到 `stream Remote methods must be opened through the stream carrier`
// ——界面上就是终端卡在「正在启动…」。上游的 `TypertRemoteService` 只把绑定挂在实例上、等 gateway 的
// source 扫描；而那次扫描在第一次 remote 调用时就冻结了（`srcClaims ??= …`），`TerminalDefault` 又排在
// gateway 之后装，所以必须显式登记。
import { TYPERT_REMOTE as TERMINAL_REMOTE } from "@deepseek-ai/dsh-api-terminal-controller/remote";
import { inject, Injectable, type OnInit } from "@morlay/zephyr";
import { Typert } from "@morlay/zephyr-app";

/** `terminal` 组的端点 wire 登记：把上游 controller 的 remote descriptor 登记给网关。 */
@Injectable()
export class TerminalEndpointRow implements OnInit {
  private readonly typert = inject(Typert);

  /** 登记 `terminal/*` 的调用描述（`MuxServer` 据此判流式）。 */
  onInit(): void {
    this.typert.remotes.register(TERMINAL_REMOTE);
  }
}
