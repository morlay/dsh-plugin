import { configure, provide } from "@morlay/zephyr";
import { AgentDirectoryDefault } from "./agent-directory.service.ts";
import { LlmDefault } from "./llm.service.ts";
import { SystemPromptDefault } from "./system-prompt.service.ts";
import { AgentDefaultModelDefault } from "./agent-default-model.service.ts";
import { LlmRetry } from "./llm-retry.service.ts";
import { LaunchEnvironmentDefault } from "./launch-environment.service.ts";
import { TimerDefault } from "./timer.service.ts";
import { ToolRegistryDefault } from "./tool-registry.service.ts";
import { ToolRegistrationsDefault } from "./tool-registrations.service.ts";
import { AgentIdleGuard } from "./agent-idle-guard.service.ts";
import { AgentScopedRowsDefault } from "./agent-scope.ts";
import { AgentPresetsStub } from "./agent-presets.stub.ts";

// **agent 的骨架装配面**。
//
// 默认配置走 `provide` 的第二个参数（`configure(...)`）：不写成 `{ provide, config }` 的清单条目——
// 那样实现类的 `static Config` 与 `configure` 的类型推导都丢了。
//
// 循环期（循环本体、执行器、检查点、输出与调用策略、子代理派生）在
// `@morlay/dsh-agent-loop` 的 `provideAgentLoop()`；装配面分两段装，最小装配才成立。
// 顺序即装配顺序：适配行的契约面在它自己的 `onInit` 之后才就位。
export const provideAgent = provide(
  [
    AgentDirectoryDefault,
    LlmDefault,
    // 这两条要 `configure` 给的默认值：类必须先在清单里——`configure` 只替换**既有**条目。
    SystemPromptDefault,
    AgentDefaultModelDefault,
    ToolRegistryDefault,
    // 注册项读口：排在注册表之后（它 inject 注册表）。PTC 根下 `getAll()` 只有 `run_code`，
    // 需要枚举注册项的消费方（模式白名单收窄、工具说明汉化）读这一行。
    ToolRegistrationsDefault,
    TimerDefault,
    LaunchEnvironmentDefault,
    LlmRetry,
    // 开发态换树前的「agent 忙不忙」：登记在注册表之后（它 inject 注册表）。
    AgentIdleGuard,
    // per-agent 装配的装行能力：agent 创建处注入它，每个 agent 的 `agentCtx` 上调一次。
    AgentScopedRowsDefault,
    // 部署级 preset roster：0.2.3 的会话创建在"带了 `agentPreset` 但没有 roster"时直接抛
    // `agent-preset/conflict`。本部署只有一份行清单，这里登记那一个 id（见该文件的说明）。
    AgentPresetsStub,
  ],
  [
    configure(SystemPromptDefault, { personaPrefix: "" }),
    configure(AgentDefaultModelDefault, {
      provider: "deepseek-official",
      model: "deepseek-flash",
    }),
  ],
);
