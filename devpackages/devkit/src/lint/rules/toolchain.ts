// 工具链自身与**非产品文件**的例外。这些 override 说的都是「这个文件不是我们的产品代码」。

import type { OxlintConfig } from "oxlint";

const toolchain: OxlintConfig = {
  overrides: [
    {
      // **oxlint 插件自己的文件**：插件协议要求 `export default { rules }`（那是 oxlint 的加载契约），
      // 而本仓的 `import/no-default-export` 是为**产品代码**定的（默认导出让 tree-shaking 与
      // 「一个名字一个 home」都变难）。插件不是产品代码，是工具链产物——用 override 而不是逐行 disable。
      files: ["devpackages/devkit/src/lint/**"],
      rules: {
        "import/no-default-export": "off",
      },
    },
    {
      // 非 TS 文件（`.js` / `.mjs` / `.cjs`）没有类型面：`typescript/*` 里的类型规则在这里只会产出
      // 「Unexpected any value」这类噪音（`register.mjs` 4 处、`node-stub.cjs` 各 5 处）。
      // 语义类规则（`no-undef`、`import/*`）仍生效。
      files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
      rules: {
        "typescript/strict-boolean-expressions": "off",
      },
    },
    {
      // 配置文件是**工具的约定**，不是我们的模块：`defineConfig(...)` / `satisfies ZephyrConfig` 这类
      // 加载器只认默认导出（vite / vitest / tsdown / zephyr CLI 都是按 `module.default` 取），
      // 所以这些文件必须 `export default`，不是可以改掉的写法。
      files: ["vitest.config.ts", "**/*.config.ts", "oxlint.config.ts"],
      rules: {
        "import/no-default-export": "off",
      },
    },
  ],
};

export default toolchain;