// session-mode 的**契约面**（`@morlay/session-mode/contract`）：进程内的端口（宿主半按它取服务）+
// 两端共用的形状与纯函数。包内跨面引用一律走这个出口（`@morlay/session-mode/contract`），不写
// `../contract/xxx.ts`——相对路径穿面会让面边界无法判（判据见 devkit 的 `cross-face-needs-package-name`）。
//
// 一次转出整个面（不是按文件各开一条路）：出口是发布面的一部分，改文件布局不会破对外契约。
export * from "./context-assembler.contract.ts";
export * from "./mode-config.ts";
export * from "./mode-config-rules.ts";
export * from "./session-mode.contract.ts";
export * from "./session-mode-shapes.ts";
export * from "./session-scope.contract.ts";
export * from "./tool-group-ref.ts";
