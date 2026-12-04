// 默认模型契约：令牌按服务语义命名（上游注册名 `agentDefaultModel`）。
import type AgentDefaultModelConfig from "@deepseek-ai/dsh-agent-default-model";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/client";

/**
 * 能力词汇：模型选择的投影定义（`modelSelection` 的纯 fold）：登记到 `sessionProjections` 就有这一面。
 *
 * 上游把它放在 `@deepseek-ai/dsh-agent` 的 model-selection 模块里；这里与「默认选哪个模型」放在一处，
 * 因为两者是同一件事的两半（一个是会话里的选择，一个是没有选择时的默认）。
 */
/** `modelSelectionProjectionDefinition`（模型选择的投影定义，是数据）是**值**：在包根（宿主值面）。 */

/**
 * 能力词汇：一次模型选择的完整取值（provider、model 与可省略的推理强度）。
 *
 * 摆在契约面上的理由：它不是某一条调用路径的私有形状，而是**跨接缝的同一个词**——`agent/pre-step` 的
 * payload 带的是"这一步捕获的那次选择"（重试沿用同一个值），会话里的 `modelSelection` 投影也以它为单位。
 * 下游（如 `session-mode`）照这个词写自己的事件参数表，就不再各写一份 `{ provider, model }`。
 */
export type { ModelSelection } from "@deepseek-ai/dsh-agent/types";

@Injectable({ name: "agentDefaultModel" })
export abstract class AgentDefaultModel {
  abstract readonly currentSelection: AgentDefaultModelConfig["currentSelection"];

  abstract readonly saveSelection: AgentDefaultModelConfig["saveSelection"];
}

/**
 * 覆盖守卫（严格）：上游 `AgentDefaultModelConfig` 的每个成员都要有同名、同签名的对应项。
 *
 * 为什么不是 `implements`：上游那份是 cordis `Service` **类**（带私有成员），`implements` 会报
 * TS2720（"Did you mean to extend … and inherit its members as a subclass?"）。签名守卫在这里等价：
 * 漏成员或签名对不上，编译期都会报出成员名（诊断的第二行）。
 */
export type AgentDefaultModelCovered = AssertTrue<
  AssertCoveredStrict<AgentDefaultModelConfig, AgentDefaultModel>
>;
