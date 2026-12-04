// 测试与 fixture 的豁免。**只豁免说得清理由的形态**——override 不许变成「测试文件免检」。

import type { OxlintConfig } from "oxlint";

const tests: OxlintConfig = {
  overrides: [
    {
      // 测试要检查「到底发出了哪些事件」，只能靠这三个同步读口：上游
      // [废弃说明](../../vendor/deepseek-harness/.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md)
      // 明写「仓库测试文件可以调用它们」，并给了同样的 allow 名。**只豁免这三个名字**，
      // 其它已弃用面在测试里照样报。
      // 字符串形式的 allow 是**按名字全局匹配**（不认包，oxlint 已把它标成将来会移除的写法）：
      // 它连带豁免同名声明，这正是上游那份说法的口径。
      files: ["**/__tests__/**", "**/*.spec.ts", "**/*.spec.tsx", "**/*.spec.dom.ts", "**/*.spec.dom.tsx"],
      rules: {
        "typescript/no-deprecated": [
          "error",
          { allow: ["snapshotEvents", "ownEvents", "eventAt"] },
        ],
      },
    },
    {
      // fixture 的第一个参数是**依赖对象**：用不到依赖时就是 `async ({}, use) => …`（vitest 的标准写法）。
      // 这里的空对象解构不是笔误，是接口形状，所以不按 no-empty-pattern 报。
      files: ["**/src/testing/**", "**/testing/index.ts", "**/fixtures.ts", "**/__tests__/**"],
      rules: {
        "no-empty-pattern": "off",
      },
    },
  ],
  // 这两条是**全局规则**（原 `.oxlintrc.json` 就在顶层 `rules` 里）：它们描述的是「测试怎么写」的
  // 通用约定，不是「测试文件才适用」的豁免。放进 override 会让非测试文件完全不判，等于少两条规则。
  rules: {
    // 测试生命周期归 fixture，不归 vitest 钩子（见 `.agents/standards/how-to-verify.md`）。
    "vitest/no-hooks": "error",
    // `vi.fn()` 的类型多数能从上下文推导（赋值给带签名的参数、`mockImplementation` 等），
    // 强制写类型参数只是把同一件事写两遍；确实推导不出的地方由 `tsc` 报错，不需要 lint 兜。
    "vitest/require-mock-type-parameters": "off",
  },
};

export default tests;