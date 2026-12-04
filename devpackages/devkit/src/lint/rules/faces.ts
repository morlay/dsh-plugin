// **面边界**（`.agents/standards/how-to-write.md` 的「域包的三层」与「面边界」）。
//
// 这里只有一条「浏览器半别引包根」的 `no-restricted-imports`——它管的是**自家包**（`@morlay/*`）。
// 上游包的值面约束（`ui` 不引上游包根、`dsh-client-ui-*` 只在 ui、`*/remote` 只在 endpoint）由
// `devpackages/devkit` 的 `value-face` 判据与 `zephyr-agent` 插件负责，不在这里重复。

import type { OxlintConfig } from "oxlint";

/**
 * 浏览器半不许引的**宿主包根**：这些包的包根出宿主实现（service / 上游实现类），
 * 引一次就把整棵宿主树拖进前端 bundle。`allowTypeImports` 放行类型导入（擦除后无痕迹）。
 */
const HOST_ROOTS: readonly string[] = [
  "@morlay/dsh-agent",
  "@morlay/dsh-agent-loop",
  "@morlay/dsh-agent-team",
  "@morlay/dsh-auth",
  "@morlay/dsh-command",
  "@morlay/dsh-conversation",
  "@morlay/dsh-fs",
  "@morlay/dsh-job",
  "@morlay/dsh-permission",
  "@morlay/dsh-ptc",
  "@morlay/dsh-sandbox",
  "@morlay/dsh-session",
  "@morlay/dsh-session-persistence",
  "@morlay/dsh-setting",
  "@morlay/dsh-shell",
  "@morlay/dsh-skill",
  "@morlay/dsh-storage",
  "@morlay/dsh-upload",
  "@morlay/dsh-workspace",
  "@morlay/better-session",
  "@morlay/session-mode",
  "@morlay/zephyr-app",
];

const faces: OxlintConfig = {
  overrides: [
    {
      // 浏览器半（`ui` / `client` 面）：只许引 `./contract` / `./endpoint` / `./ui` 子面。
      files: ["**/src/ui/**", "**/src/client/**"],
      excludeFiles: ["**/__tests__/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                // 展开成可变数组：`no-restricted-imports` 的 `group` 要 `string[]`，直接传 `readonly` 会 TS4104。
                group: [...HOST_ROOTS],
                allowTypeImports: true,
                message:
                  "浏览器半别引包根：包根出宿主实现（service / 上游实现类），会把宿主树拖进前端 bundle；" +
                  "改引该包的 /contract、/endpoint 或 /ui 子面（类型导入不受限）",
              },
            ],
          },
        ],
      },
    },
  ],
};

export default faces;