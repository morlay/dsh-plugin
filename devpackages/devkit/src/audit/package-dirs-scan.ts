#!/usr/bin/env node
// `just audit` 的**目录名与包名一致**那一步：挂在根汇总（要跨 family 看每个包的目录，逐包扫描看不见别人）。
//
// 判据本身在 `package-dirs.ts`；这里只做报告与退出码。报告要能直接看出「该改哪一段」。
import { scanPackageDirs } from "./package-dirs.ts";

const { packages, violations } = await scanPackageDirs(process.cwd());

// 一个包都没判到 = 判据没跑起来：**不能当通过**（与 `docs-scan.ts` / `deploy-scan.ts` 同口径）。
if (packages === 0) {
  console.error("✗ 目录名一致性：一个包都没判到（判据没跑起来，别当通过）");
  process.exit(1);
}

console.log(
  (violations.length === 0 ? "✓ " : "✗ ") +
    "目录名 = 包名去 scope（`packages/*/*` 的末级目录；判 " +
    String(packages) +
    " 个包）",
);
for (const violation of violations) {
  console.log("    " + violation.dir);
  console.log("      ↳ 包名是 " + violation.pkg + "：目录该改名成 " + violation.expected);
}
process.exit(violations.length === 0 ? 0 : 1);
