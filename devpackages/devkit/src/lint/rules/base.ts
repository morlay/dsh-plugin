// oxlint 的**基础配置**：插件集、分类、类型感知开关、忽略项。
//
// 规则按**域**拆在同目录的其它文件里，由 `./index.ts` 组合，根上的 `oxlint.config.ts` 只有一行 import。
// 放在 `devpackages/devkit` 而不是仓库根：这些是**判据**，与 `audit/` 同属工具链层
// （`devpackages/AGENTS.md`：本层出「判据、生成物、构建期清单写回」）。
import type { OxlintConfig } from "oxlint";

// 生成物路径的 home 在 `../base-manifest.ts`（`index.ts` 与各规则共用同一份，不许各写一遍）。
export { PACKAGE_EXPORTS_MANIFEST } from "../base-manifest.ts";
const base: OxlintConfig = {
  plugins: ["typescript", "unicorn", "oxc", "node", "vitest", "promise", "react", "react-perf", "import"],
  categories: {
    correctness: "error",
    suspicious: "error",
  },
  options: {
    typeAware: true,
    typeCheck: true,
  },
  ignorePatterns: [
    "target/**",
    "vendor/**",
    "lib/**",
    "**/dist/**",
    "**/src/vendor/**",
  ],
};

export default base;