// PTC 工具注册表（适配行，不声明对外服务）：上游把「谁提供模型面的工具入口」拆成独立插件，PTC 就是其中一份。
//
// 上游导出的是「一个类 + 一个 `apply`」（alpha.3 起从「执行器」改成「根注册表」）：
//
//   export const name = 'ptc-tool-registry'
//   export const inject = ['tools', 'systemPrompt', 'ptcRuntime']
//   export function apply(ctx, config) { new PtcToolRegistry(ctx, { name: 'run_code', config }).mountRoot() }
//
// 它做两件事，都是**只有它能做**的：注册 `tools:sdk` 那一段 system 骨架、把模型面的条目收成 `run_code` 一条
// （其余工具只作为程序里的绑定）。所以「装了 `ptcRuntime`」不等于「PTC 生效」——缺这一行时装配照常起来、
// 会话照常建，只是模型面还是普通工具清单，且没有任何报错。
//
// 与 `ToolExecutorNative` 同构（见 `@morlay/dsh-agent-loop` 的 `tool-executor.service.ts`）：上游按 cordis ctx
// 语义写，`fromCordis` 的 `mount` 把 deps 放进这一行的作用域，上游才读得到 `ctx.tools` / `ctx.systemPrompt` /
// `ctx.ptcRuntime`。
//
// **一个 scope 只能有一个根注册表**（上游 `setRoot` 抛 `Only one root tool registry may be installed in each
// scope`）：这一行声明了 `@AgentScoped()`，根装进**每个 agent 的 scope**——上游 `setRoot` / `selectRoot` 本来就
// 按 `scopeOf(ctx)` 分层，agent 选最近的自己那一份，root 的 native 不影响它。
import * as PtcExecutorPlugin from "@deepseek-ai/dsh-tool-registry-ptc";
import { SystemPrompt, ToolRegistry } from "@morlay/dsh-agent";
import { inject, Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { PtcRuntime } from "./contract/ptc-runtime.contract.ts";
import { AgentScoped } from "@morlay/dsh-agent";

@AgentScoped()
@Injectable()
export class ToolExecutorPtc extends fromCordis(PtcExecutorPlugin) {
  tools = inject(ToolRegistry);

  systemPrompt = inject(SystemPrompt);

  ptcRuntime = inject(PtcRuntime);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, {
      tools: this.tools,
      systemPrompt: this.systemPrompt,
      ptcRuntime: this.ptcRuntime,
    });
  }
}
