// oxlint 的入口配置：**规则表在 `devpackages/devkit/src/lint/`**（判据归工具链层，与 `audit/` 同层）。
//
// 这个文件只有一行转发：oxlint 只认根上的 `oxlint.config.ts`，而配置的 home 不在这里。
// 改规则去 `devpackages/devkit/src/lint/rules/*.ts`，按域分文件。

export { default } from "./devpackages/devkit/src/lint/index.ts";