#!/usr/bin/env node
// `just audit` 的**文档判据**那一步（挂在根汇总，不是逐包：文档跨包，逐包扫描看不到别的包的 md）。
//
// 判据本身在 `docs-links.ts`（规则、边界、两档口径都在那里）；这里只做报告与退出码。
// 每条违规打三行：`文件:行  判据` + 那一行原文 + 为什么不行 —— 报告要能直接定位。
import { DOC_RULES, formatViolation, scanDocs, type DocRule } from "./docs-links.ts";

/**
 * 规则清单（`DOC_RULES` 的键就是规则名：`Object.keys` 给字符串，这里按声明收成 `DocRule`）。
 * @param rules - 规则表。
 * @returns 规则名数组。
 */
function docRulesOf(rules: Readonly<Record<string, unknown>>): DocRule[] {
  return Object.keys(rules).filter((key: string): key is DocRule => key in rules);
}
const { files, violations } = await scanDocs(process.cwd());
const rules = docRulesOf(DOC_RULES);

// 一份 md 都没扫到 = 判据没跑起来：**不能当通过**（`summarize.ts` 的空输入也是这个口径）。
if (files === 0) {
  console.error("✗ 文档引用：一份 md 都没扫到（判据没跑起来，别当通过）");
  process.exit(1);
}

const errors = violations.filter((violation) => DOC_RULES[violation.rule].mode === "error");
console.log((errors.length === 0 ? "✓ " : "✗ ") + "文档引用（" + String(files) + " 份 md）");
for (const rule of rules) {
  const list = violations.filter((violation) => violation.rule === rule);
  const meta = DOC_RULES[rule];
  const mark = list.length === 0 ? "✓" : meta.mode === "error" ? "✗" : "·";
  console.log(
    "  " +
      mark +
      " " +
      rule.padEnd(19) +
      String(list.length).padStart(4) +
      " 处 —— " +
      meta.summary +
      (meta.mode === "warn" ? "（warn：只计数，不计退出码）" : ""),
  );
}

// 明细只打 error 档：warn 档的存量是「下一轮的待办」，每次刷 60 行会把真红的项淹掉。
for (const violation of errors) {
  console.log(
    formatViolation(violation)
      .split("\n")
      .map((line) => "    " + line)
      .join("\n"),
  );
}

process.exit(errors.length === 0 ? 0 : 1);
