// LLM 的**调用面词汇**（上游 `@deepseek-ai/dsh-llm`）：请求选项、响应块、模型信息与失败码。
//
// 适配基类 `LlmAdapter` 不在这里：它是实现基类，走 `/server`（`packages/agent/dsh-agent/src/server`）。
//
// **类型一律走 `/types`**（上游 `src/types.ts`：纯类型面，不带运行期）。契约面两端共用，从 `/types` 取
// 就没有把包根那份实现（`createRequire`、zod 表）带进浏览器闭包的风险。`types.ts` 里没有的两个
// （`LlmCallConfig` / `ResolvedRetryPolicy`：上游放在 `src/call-config.ts` / `src/retry-policy.ts`，没有出口面）
// 才留包根——它们是纯类型，擦除后不建绑定。
// 失败码 `CONTEXT_WINDOW_EXCEEDED_CODE` 与三个造消息的纯函数（`createMessage` /
// `createDeveloperMessage` / `createToolResultMessage`）是**运行期值**：在包根（宿主值面，
// 见 `src/index.ts`）。契约面只出类型——这一面两端共用，一条上游值边就把上游运行时拖进浏览器半。
export type {
  GenerateOptions,
  LlmResolvedModelInfo,
  StreamChunk,
} from "@deepseek-ai/dsh-llm/types";
/** 一次调用的配置（上游 `src/call-config.ts`：`types.ts` 里没有它，也没有对应的出口面）。 */
export type { LlmCallConfig } from "@deepseek-ai/dsh-llm";

// provider 目录与「替某个设置命名空间去问模型」的形状：`endpoint` 面的 wire 载荷类型（`llm-*` 那几个
// `Value` / `Request`）就是它们。**放在契约面**：端点面与 ui 面只许引契约，不引包根。
/** 一个 provider 路由的展示元数据（`llm/listProviders` 的条目）。 */
export type { LlmProviderInfo } from "@deepseek-ai/dsh-llm/types";
/** 一次模型发现的请求体（字段全可选：基址、API 形态、密钥引用）。 */
export type { LlmModelDiscoveryRequest } from "@deepseek-ai/dsh-llm/types";
/** 发现到的一个模型（`llm/discoverModels` 的条目）。 */
export type { LlmDiscoveredModel } from "@deepseek-ai/dsh-llm/types";

// 一次失败请求的两件事实：归一化后的失败（`agent/request-error` 的 `failure`）与当时生效的重试策略
// （同一事件的 `retryPolicy`）。订阅那条事件的包要按这两个词声明参数表，所以它们在契约面上。
/** 可序列化的模型请求失败事实（provider/transport 归一化后的结果）。 */
export type { LlmFailure } from "@deepseek-ai/dsh-llm/types";
/** provider 注册那一刻捕获、之后不变的重试策略。 */
export type { ResolvedRetryPolicy } from "@deepseek-ai/dsh-llm";
