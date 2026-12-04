// agent 域的**端点面**（`@morlay/dsh-agent/endpoint`）：两端共用的值与类型，一个 barrel 到此为止。
//
// **这个 barrel 不带上游的 remote 令牌**（`@deepseek-ai/dsh-llm/remote` 之类）：令牌是浏览器半的
// 挂载依赖，挂在 `src/ui/<组>.endpoint.client.ts` 的 `onInit` 里。它一旦从这里转出，引这个 barrel 的模块
// （含只做转发的客户端）静态闭包里就会拖进上游的 zod 表。
export * from "./llm.endpoint.ts";
export * from "./subagents.endpoint.ts";
