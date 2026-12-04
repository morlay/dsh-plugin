// **手写契约的转出口**（人维护，不在生成清单里）。
//
// 这里住的是**生成器产不出来的**契约——它们不是上游服务面的投影，而是本仓自造的端口：
//   - `command-catalog.ts`：`commands/list` 的只读目录（「某会话能看见什么」与「谁能注册命令」是两件事）；
//   - `command-runner.ts`：`commands/execute` 的执行端口（返回结算值，不是 `void`）。
export * from "./command-catalog.ts";
export * from "./command-runner.ts";
