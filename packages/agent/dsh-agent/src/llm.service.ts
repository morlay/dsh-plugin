// LLM 运行时：上游 `LlmRuntime` 经 `fromCordis` **直装**（接线行，包根）。
//
// **两参形态不是可选项**：单参 `fromCordis(LlmRuntime)` 会把令牌按包名派生，`inject(Llm)` 立刻没有提供者
// （`Llm` 是我们的注入契约，`dsh-setting` / 会话行都在读它）。两参 = 同一个实例，令牌仍是 `Llm`。
//
// **这里不注册 remote**：端点调用描述的登记归 server 面的装配清单（`server/llm.endpoint.ts`）。
import { LlmRuntime } from "@deepseek-ai/dsh-llm";
import { Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { Llm } from "@morlay/dsh-agent/contract";

@Injectable()
export class LlmDefault extends fromCordis(Llm, LlmRuntime) {
  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx);
  }
}