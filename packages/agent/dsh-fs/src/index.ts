// fs 域的包根：`FileSystem` 契约（进程内端口）。
//
// 实现不在本包：它要 `SandboxPolicy` 才能 mount，住在沙箱域的行里（`@morlay/dsh-sandbox` 的 `FsSandbox`）。
// 消费方从这里取契约；`./endpoint` 只用于两端共用的声明（本包没有 remote 面，所以那条出口不开）。
export * from "./contract/index.ts";
export * from "./local-file-system.ts";

// 上游 fs 的**值面**（宿主侧）：`FsError` 要 `instanceof` 分派、`FsVersion` 是版本品牌的铸造函数。
// 契约面只留类型（前端不用它们），值与铸造都在包根——这一层因此对两端都友好。
export { FsError, FsVersion } from "@deepseek-ai/dsh-fs";
