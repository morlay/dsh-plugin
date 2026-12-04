// agent 的**组合与作用域词汇**：preset（组合面）与 scope（作用域工具）。
//
// 上游分别是 `@deepseek-ai/dsh-agent-preset-registry` 与 `@deepseek-ai/dsh-scope`；两者都服务 agent 域。
export type { PresetDefinition } from "@deepseek-ai/dsh-agent-preset-registry";
// 上游 `dsh-agent-preset-registry` 的**默认导出**（preset 组合的装配清单）是运行期值：在包根
// （`src/index.ts` 的 `AgentPresets`）。契约面只出类型。
/** `createScope` / `bindScopeParent` / `scopeOf` / `scopeTarget`（纯函数）是**值**：在包根（宿主值面）。 */
