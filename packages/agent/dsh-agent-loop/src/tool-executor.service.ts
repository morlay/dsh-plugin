// 原生工具注册表（适配行，不声明对外服务）：上游把「谁提供模型面的工具入口」拆成了独立插件。
//
// 上游导出的是「一个类 + 一个 `apply`」（alpha.3 起从「执行器」改成「根注册表」）：
//
//   export class NativeToolRegistry implements ToolRegistry { register/include/get/getAll }
//   export function apply(ctx) { ctx.tools.setRoot(new NativeToolRegistry()) }
//
// **为什么仍然需要 `fromCordis`**：`apply` 按 **cordis ctx 语义**写（`ctx.tools.setRoot(...)` 读的是服务实例
// 自己的 ctx，作用域也从那里取）。而我们 Provider 的 `onInit(ctx)` 拿到的是 cordis 行 ctx，`tools` 是我们的
// 令牌、不在 cordis 名字表上，直接跑 `apply` 会抛 `cannot get property "tools" without inject`。
// `fromCordis` 的 `mount(ctx, undefined, { tools })` 正是把 deps 放进这一行的作用域，让上游按它期望的方式
// 读到 `tools`——这一层不是多余的包装，是**语义适配**。
//
// 为什么这一行必须存在：agent loop 在 turn 开始时要求作用域里已经选定根注册表，否则整轮直接以
// `TOOL_REGISTRY_UNAVAILABLE`（"The selected tool registry is unavailable…"）结束（假 LLM 一次都不会被调用）。
import * as ToolExecutorNativePlugin from "@deepseek-ai/dsh-tool-registry-native";
import { inject, Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { ToolRegistry } from "@morlay/dsh-agent";

@Injectable()
export class ToolExecutorNative extends fromCordis(ToolExecutorNativePlugin) {
  tools = inject(ToolRegistry);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, { tools: this.tools });
  }
}
