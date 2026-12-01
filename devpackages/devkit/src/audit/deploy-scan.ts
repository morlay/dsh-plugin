#!/usr/bin/env node
// `just audit` 的**部署值读点**那一步（挂在根汇总，不是逐包：允许清单是跨包的一张全仓表）。
//
// 判据本身在 `deploy-values.ts`；这里只做报告与退出码。每条违规两行：位置 + 命中写法、以及为什么不行 ——
// 报告要能直接定位，也要能直接看出「该怎么改」。
import { formatDeployViolation, scanDeployValues } from "./deploy-values.ts";

const { files, violations, staleAllows } = await scanDeployValues(process.cwd());

// 一个文件都没判到 = 判据没跑起来：**不能当通过**（与 `docs-scan.ts` 同口径）。
if (files === 0) {
  console.error("✗ 部署值读点：一个文件都没判到（判据没跑起来，别当通过）");
  process.exit(1);
}

console.log(
  (violations.length === 0 && staleAllows.length === 0 ? "✓ " : "✗ ") +
    "部署值读点（包内不自己算 home：`dshHomePath` / `resolveDshHome` / `homedir` / `DSH_HOME`；判 " +
    String(files) +
    " 个生产文件）",
);
for (const violation of violations) {
  console.log(
    formatDeployViolation(violation)
      .split("\n")
      .map((line) => "    " + line)
      .join("\n"),
  );
}
// 清单过期也红：留着它就是在替一个不存在的豁免背书，下一处读点会以「已经白名单了」的理由滑过去。
for (const path of staleAllows) {
  console.log("    " + path + "  允许清单里的这一项已经不再命中：删掉它");
}
process.exit(violations.length === 0 && staleAllows.length === 0 ? 0 : 1);
