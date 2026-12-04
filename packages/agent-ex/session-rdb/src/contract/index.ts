// better-session 的契约面（`@morlay/session-rdb/contract`）：进程内的端口 + 各面共用的形状与纯函数。
//
// 包内跨面引用一律走这个出口（`@morlay/session-rdb/contract`），不写 `../contract/xxx.ts`——相对路径穿面会让
// 面边界无法判（判据见 devkit 的 `cross-face-needs-package-name`）。一次转出整个面，改文件布局不破对外契约。
export * from "./batch-result.contract.ts";
export * from "./consistency.contract.ts";
export * from "./data-shapes.contract.ts";
export * from "./session-admin.contract.ts";
export * from "./session-agent-control.contract.ts";
export * from "./session-failure.contract.ts";
export * from "./session-rdb-store.contract.ts";
export * from "./session-usage.contract.ts";
export * from "./storage-repository.contract.ts";
// 持久化那一面就是上游的契约（本包只做替换实现，不另立形状）。
export { SessionPersistence } from "@morlay/dsh-session-persistence";
