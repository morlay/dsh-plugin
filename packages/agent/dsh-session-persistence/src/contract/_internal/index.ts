// **手写契约的转出口**（人维护，不在生成清单里）。
//
// 这里住的是**生成器产不出来的**契约：
//   - `handle.ts`：落盘句柄与失败的**词汇**（上游 `@deepseek-ai/dsh-session-persistence` 的类型转出）。
//     生成器只投影 Context 服务面，不产纯类型转出——而这一面两端共用，缺了实现方就没法写签名。
export * from "./handle.ts";
