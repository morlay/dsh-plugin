// command 的**宿主半**（`@morlay/dsh-command/server`）：
//   `CommandEndpointDefault` 实现 `endpoint/` 的组契约并注册到 wire；
//   `RegistryCatalog` / `RegistryRunner` 是同进程直连注册表的端口实现（单机模式、集成测试）。
export { CommandEndpointDefault } from "./commands.endpoint.ts";
export { RegistryCatalog } from "./registry-catalog.ts";
export { RegistryRunner } from "./registry-runner.ts";
export { provideCommand } from "./command.provide.ts";

// 上游门面：**只出被消费的**那一个类型 `CommandDescriptor`；`CommandInvocation` / `CommandResult` 是两端
// 共用的词汇，home 在契约面（`../contract/command-entry.ts`），这里反向转出，宿主侧的老入口不用改。
// 上游其余符号（`CommandId` / `CommandDefinitionId` / `parseCommand` / `name` …）没有消费方，不再整包透传
// ——要用的人直接引 `@deepseek-ai/dsh-commands`。
export type { CommandDescriptor } from "@deepseek-ai/dsh-commands";
export type { CommandInvocation, CommandResult } from "../contract/command-entry.ts";
