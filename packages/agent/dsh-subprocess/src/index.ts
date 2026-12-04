// 子进程域的包根：契约 + 默认实现。
//
// 上游 `@deepseek-ai/dsh-subprocess` 是独立包（`Context` 键 `subprocess`），本域因此独立成包：
// 起进程的能力（沙箱执行器 / ptc / 打开方式 / 产物）都从这里取，不经 `dsh-shell`——
// shell 是「用什么 shell 跑」，subprocess 是「怎么起进程」，两件事各有 owner。
export * from "./contract/index.ts";
export * from "./subprocess.service.ts";

// 装配函数在 `./server`（本包没有 ui 面，root 不出 `provideXxx`）。
