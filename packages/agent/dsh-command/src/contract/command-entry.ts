// 一条命令的形状：`CommandCatalog` 的返回项、RPC 的 `commands/list` 响应也用它。
//
// **就是上游那份**（`CommandDescriptor`）：手抄过一次（`definitionId: string` / `input: unknown`），
// 结果是 wire 类型比协议更松——按 `Typerted` 的投影开守卫时，红的就是这两个字段。
export type { CommandDescriptor as CommandEntry } from "@deepseek-ai/dsh-commands/types";
// 一条命令的**执行面形状**（入参与结果）：`CommandContribution.handler` 的签名就是它。
// 放契约面而不是宿主面（`./server`）：它是两端共用的词汇，契约面自引 `/server` 会踩面入口纪律。
export type { CommandInvocation, CommandResult } from "@deepseek-ai/dsh-commands";
// `commands/execute` 的结果形状（上游 `CommandExecution`）：执行器契约（`./command-runner.contract.ts`）与
// 端点面都按它说话，所以 home 在契约面——契约面引端点面（`contract→endpoint`）在面矩阵里是红。
export type { CommandExecution as CommandExecuteValue } from "@deepseek-ai/dsh-commands/types";
