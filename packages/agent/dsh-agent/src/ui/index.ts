// agent 的**浏览器半**：只出跨端契约的客户端形态（宿主侧实现在 `src/server/`）。
//
// 这里不引宿主专属的包根：`../endpoint/index.ts` 是两端共用面，客户端类只多一个 `Remote` 字段。
// **上游 remote 令牌的依赖只在这里**（各组 client 行自己挂载），两端共用的 endpoint barrel 不带它。
export { LlmEndpointClient } from "./llm.endpoint.client.ts";
export { SubagentsEndpointClient } from "./subagents.endpoint.client.ts";
