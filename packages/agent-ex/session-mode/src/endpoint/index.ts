// session-mode 的 **RPC 面**（`@morlay/session-mode/endpoint`）：组契约 + 两端共用的形状。
//
// 与包根的分界：包根是 host 契约与默认实现；这里只放两端都要读的声明，浏览器半因此不必引包根。
// 形状与纯函数（`mode-config` / `session-mode-shapes`）的 home 是 `src/contract/**`——`ui` 面只许够
// `./` 与 `../contract/**`，够端点面要走这个出口。这里转出它们，是为了出口本身不缩水。
export * from "../contract/mode-config.ts";
export * from "../contract/session-mode-shapes.ts";
export * from "./session-mode.endpoint.ts";
