#!/usr/bin/env node
// `just audit` 的**发布包 repository 一致**那一步：挂在根汇总（要读根清单的 url，逐包扫描看不见根）。
//
// 判据本身在 `repository-fields.ts`；这里只做报告与退出码。报告要能直接看出「现在是什么、该是什么」。
import { scanRepositoryFields } from "./repository-fields.ts";

const { packages, violations } = await scanRepositoryFields(process.cwd());

// 一个包都没判到 = 判据没跑起来：**不能当通过**（与 `docs-scan.ts` / `package-dirs-scan.ts` 同口径）。
if (packages === 0) {
  console.error("✗ 发布包 repository 一致性：一个包都没判到（判据没跑起来，别当通过）");
  process.exit(1);
}

console.log(
  (violations.length === 0 ? "✓ " : "✗ ") +
    "发布包 repository = 根清单 url + 该包相对路径（判 " +
    String(packages) +
    " 个包）",
);
for (const violation of violations) {
  console.log("    " + violation.dir);
  console.log(
    "      ↳ 现在是 " +
      JSON.stringify(violation.actual) +
      "，该是 " +
      JSON.stringify(violation.expected),
  );
}
process.exit(violations.length === 0 ? 0 : 1);
