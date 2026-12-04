// agent 域的**契约面**（`@morlay/dsh-agent/contract`）：进程内的端口，不涉及 remote。
export * from "./agent-directory.contract.ts";
// 工具面的公共词汇（`ToolCallId` / `defineTool` / `agentEvents`）是**值**：`ToolCallId` 在 `./server`，
// 其余两个在包根（`src/index.ts`）。契约面只出类型。
export * from "./llm-vocabulary.contract.ts";
export * from "./composition-vocabulary.contract.ts";
export * from "./agent-default-model.contract.ts";
export * from "./launch-environment.contract.ts";
export * from "./llm.contract.ts";
export * from "./tool-registry.contract.ts";
// 注册项读口：枚举「这个作用域注册了哪些工具」（PTC 根下也只有公开读口能给，见该文件头）。
export * from "./tool-registrations.contract.ts";
// per-agent 装配的声明面（`@AgentScoped()` / `AgentScopedRows`）：边界由 agent 声明（scope 键不导出）。
export * from "./agent-scope.ts";
export * from "./system-prompt.contract.ts";
export * from "./working-directory.contract.ts";
// LLM API 扩展注册表的契约（原 `dsh-setting`，LLM 是 agent 的核心能力）。
export * from "./deepseek-llm-api-extensions.contract.ts";
// 原 `dsh-subagent` 包的运行时契约（现在属 agent 的核心能力）。
export * from "./subagent-registry.contract.ts";
// MCP 客户端行的声明面（`@McpClient`）**不在这里**：它是装饰器实现（`fromCordis` + 上游 `dsh-mcp-client`
// 的运行时），住包根（`src/mcp-client.decorator.ts`）——契约面放值实现，等于把上游运行时拖进每个引
// 契约面的消费方。声明形状 `McpClientOptions` 随之在包根。
// 事件名（`Events` 命名空间）：也是契约的一部分。用命名空间导出，消费处一眼看出这是事件。
export * as Events from "./events.ts";

// 子代理的**请求形状**（上游 `dsh-subagent` 的公开类型）：属 agent 域的契约面，下游从这里取。
export type { SubagentPromptRequest, SubagentPromptRequestId } from "@deepseek-ai/dsh-subagent";
