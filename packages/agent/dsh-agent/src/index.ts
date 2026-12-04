// agent 的包根：**骨架**（契约 + 默认实现）与**headless 装配**。
//
// 分层：root 是 headless（契约 + 默认实现 + `provideAgent()`）；`./server` 只放 wire（端点实现 +
// 带远端的装配）；`./ui`（若有）只放浏览器面。测试因此能按层跑：headless → + server → + ui。
// **循环期的实现在 `@morlay/dsh-agent-loop`**：一轮里的执行器、检查点、工具输出与调用策略、
// 子代理派生都归它；这里只留"agent 是什么"以及边界声明（`@McpClient`）。
export * from "./contract/index.ts";

/** headless 装配：目录 / 模型 / 提示词 / 工具注册表（不带 wire）。 */
export { provideAgent } from "./agent.provide.ts";
/** headless 装配：工作目录行。 */
export { provideWorkingDirectory } from "./server/working-directory.provide.ts";
// `working_directory` 工具行随上游 `tool-working-directory` 包一起下线（0.2.3：模型不再改目录，
// 改由宿主侧 `ctx.workingDirectory.set` / SDK `setWorkingDirectory`）。

// 上游 agent 的**值**（宿主侧用）：`assembleContextFor`（装配上下文的纯函数）、
// `modelSelectionProjectionDefinition`（模型选择的投影定义，是数据）与 `agentEvents`（事件表）。
// 契约面只出类型，值在这里——契约面两端共用，一条上游值边就把上游运行时拖进浏览器半。
export { agentEvents, assembleContextFor, modelSelectionProjectionDefinition } from "@deepseek-ai/dsh-agent";

// 工具面的两个**纯函数**：造工具定义（`defineTool`）与投影成模型 schema（`projectToolSchema`）。
// `ToolCallId` 不在这里：它加载上游 llm 运行时，只出在 `./server`（见下）。
export { defineTool, projectToolSchema } from "@deepseek-ai/dsh-tools";

// 上游 llm 的**失败码与三个造消息的纯函数**：宿主侧判「上下文超窗」与拼历史时用。
// 类型（`StreamChunk` / `LlmFailure` …）仍在契约面（`contract/llm-vocabulary.contract.ts`）。
export {
  CONTEXT_WINDOW_EXCEEDED_CODE,
  createDeveloperMessage,
  createMessage,
  createToolResultMessage,
} from "@deepseek-ai/dsh-llm";

// preset 组合的**装配清单**（上游 `dsh-agent-preset-registry` 的默认导出）。装配面按它装 preset 行。
export { default as AgentPresets } from "@deepseek-ai/dsh-agent-preset-registry";

// MCP 客户端行的声明面（`@McpClient`）：装饰器实现，要上游 `dsh-mcp-client` 的运行时，所以住包根而不是
// 契约面（`contract/index.ts` 里有同一句说明）。
export * from "./mcp-client.decorator.ts";

// 上游 system-prompt 的两个**纯渲染函数**（宿主侧拼提示词用；前端不用值，只要类型）。
export { renderContextSnapshot, renderPrompt } from "@deepseek-ai/dsh-system-prompt";

// 上游 scope 的四个**纯函数**（作用域身份要两端同一套实现）：值是宿主侧的，契约面只出类型。
export { bindScopeParent, createScope, scopeOf, scopeTarget } from "@deepseek-ai/dsh-scope";

// 上游 llm 的词（`LlmRuntime` / `StreamChunk` / `UserMessage` / 模型发现那三个）**不再在这里转出**：
// home 是契约面（`contract/llm.contract.ts` / `contract/llm-vocabulary.contract.ts`），上面的
// `export * from "./contract/index.ts"` 已把它们带到包根。**值面**（`LlmAdapter` / `MessageId` /
// `ToolCallId`）会加载上游运行时，仍只出在 `./server`。

// per-agent 装配契约（02 会并入本包）。
export * from "./contract/index.ts";

// 骨架的**默认实现**（随包根导出；`./server` 只有 wire 与装配）。
export * from "./agent-directory.service.ts";
export * from "./agent-default-model.service.ts";
export * from "./launch-environment.service.ts";
export * from "./llm.service.ts";
export * from "./llm-retry.service.ts";
export * from "./system-prompt.service.ts";
export * from "./timer.service.ts";
export * from "./tool-registry.service.ts";
export * from "./tool-registrations.service.ts";

// per-agent 装配的默认实现（装行能力）：随包根导出，装配面把它放进骨架清单。
export * from "./agent-scope.ts";

// 骨架实现：子代理注册表、MCP 资源、LLM API 扩展注册表、工作目录。
export * from "./subagent-registry.service.ts";
export * from "./mcp-resources.service.ts";
export * from "./deepseek-llm-api-extensions.service.ts";
export * from "./working-directory.service.ts";
// LLM provider 的**配置行**（两家 provider：DeepSeek API key / pi-ai）：属 agent 的装配。
export { LlmDeepseek } from "./llm-deepseek.service.ts";
export { LlmPiAi } from "./llm-pi-ai.service.ts";
export { provideLlmProviders } from "./llm-providers.provide.ts";
