// 工具面的**公共词汇**（上游 `@deepseek-ai/dsh-tools` / `dsh-agent`）：造工具的纯函数与调用身份。
//
// 上游 alpha.3 删掉了 `ToolExecutor`（执行器改成「根注册表」，形状见 `ToolRegistry` 契约），所以这里
// 不再转出执行器类型：要读注册项读 `ToolRegistrations`，要装根用 `ToolRegistry` 契约的 `setRoot`。
export { ToolCallId } from "@deepseek-ai/dsh-llm";
export { defineTool } from "@deepseek-ai/dsh-tools";
export { agentEvents } from "@deepseek-ai/dsh-agent";
