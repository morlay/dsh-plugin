#!/usr/bin/env node
// `just audit` 的**测试夹具全部入库**那一步：挂在根汇总（夹具散在各包，逐包扫描看不见别人）。
//
// 判据本身在 `fixture-files.ts`；这里只做报告与退出码。报告要能直接看出「哪个文件没进库」以及
// **是不是被 `.gitignore` 吞了**——后者才是这条要咬的错（只是没 `git add` 的，加一下就好）。
import { scanFixtureFiles } from "./fixture-files.ts";

const { files, violations } = await scanFixtureFiles(process.cwd());

// 一个夹具文件都没扫到 = 判据没跑起来：**不能当通过**（与 `docs-scan.ts` / `package-dirs-scan.ts` 同口径）。
if (files === 0) {
  console.error("✗ 测试夹具全部入库：一个夹具文件都没扫到（判据没跑起来，别当通过）");
  process.exit(1);
}

const ignored = violations.filter((violation) => violation.kind === "ignored");
const label =
  "测试夹具全部入库（`packages/**/__tests__/**/fixtures/**`：判 " + String(files) + " 个文件";
if (violations.length === 0) {
  console.log("✓ " + label + "）");
  process.exit(0);
}
console.log(
  "✗ " +
    label +
    "，" +
    String(ignored.length) +
    " 个被 .gitignore 吞了、" +
    String(violations.length - ignored.length) +
    " 个只是没 add）",
);
for (const violation of violations) {
  console.log("    " + violation.path);
  console.log(
    "      ↳ " +
      (violation.rule === null
        ? "只是没 add：`git add` 它（夹具是源文件，不是产物）"
        : "被 .gitignore 吞了（" +
          violation.rule +
          "）：`.gitignore` 的豁免要盖到它（通配，别点某一条会搬家的路径）"),
  );
}
process.exit(1);
