// 文档引用三条判据的自测：规则与边界**唯一**的 home 是 `../docs-links.ts`，这里按判据逐条断言。
//
// 用例都造**真的临时 md 树**（不去假 fs）：死链判的是「目标在不在盘上」，假出来的存在性会把
// 解析（相对路径 / 锚点 / 目录）这一层一起假掉——那正是这条判据最容易错的地方。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { formatViolation, isScannedDoc, scanDocs } from "../docs-links.ts";

/**
 * 造一棵临时 md 树。
 * @param files 相对路径 → 内容。
 * @returns 树的根（绝对路径）。
 */
async function makeTree(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "devkit-docs-links-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

describe("① 死链", () => {
  test("目标不存在就是 error；外链 / 邮箱 / 锚点 / 代码块里的都不算", async () => {
    const root = await makeTree({
      "AGENTS.md": [
        "# 根",
        "",
        "见[记录树布局](./.agents/README.md) 与[那一节的锚点](./.agents/README.md#顶层)。",
        "见[没有的那份](./.agents/missing.md)。",
        "外链[官方文档](https://example.com/x) · 邮箱[我](mailto:a@b.co) · 本节[判据](#判据)。",
        "```",
        "见[代码块里的例子](./whatever.md)。",
        "```",
        "",
      ].join("\n"),
      ".agents/README.md": "# 记录树\n",
    });
    const { violations } = await scanDocs(root);
    expect(violations.map((violation) => violation.rule)).toEqual(["dead-link"]);
    const [dead] = violations;
    expect(dead?.file).toBe("AGENTS.md");
    expect(dead?.line).toBe(4);
    // 报错要说清「按哪个路径解析的」，不然读者还得自己数 `../`。
    expect(dead?.why).toContain(".agents/missing.md");
    expect(dead?.why).toContain("目标不存在");
  });
});

describe("② label 重写文件名", () => {
  test("等于 basename / 去扩展名的 basename / 目录名都是 error；说清内容的 label 不红", async () => {
    const root = await makeTree({
      ".agents/standards/README.md": [
        "| 文件 | 说明 |",
        "| --- | --- |",
        "| [how-to-verify.md](./how-to-verify.md) | 反例：等于 basename |",
        "| [怎么验证](./how-to-verify.md) | 正例：说清点进去得到什么 |",
        "| [record-format](./record-format.md) | 反例：等于去扩展名的 basename |",
        "| [adrs](../adrs) | 反例：等于目录名 |",
        "| [各层的决策记录](../adrs) | 正例 |",
        "| [仓库根规则](../../AGENTS.md) | 正例 |",
        "| [`AGENTS.md`](../../AGENTS.md) | 反例：反引号不影响判定 |",
        "",
      ].join("\n"),
      ".agents/standards/how-to-verify.md": "# 怎么验证\n",
      ".agents/standards/record-format.md": "# 记录格式\n",
      ".agents/adrs/20260101-一条决策.md": "# 一条决策\n",
      "AGENTS.md": "# 根\n",
    });
    const { violations } = await scanDocs(root);
    expect(violations.map((violation) => violation.rule)).toEqual([
      "label-rewrite",
      "label-rewrite",
      "label-rewrite",
      "label-rewrite",
    ]);
    expect(violations.map((violation) => violation.line)).toEqual([3, 5, 6, 9]);
  });

  test("同一条命中落在代码文件上是 warn 档（只计数，不计退出码）", async () => {
    const root = await makeTree({
      ".agents/standards/README.md":
        "见 [`rules.ts`](../../devpackages/devkit/src/audit/rules.ts)。\n",
      "devpackages/devkit/src/audit/rules.ts": "export {};\n",
    });
    const { violations } = await scanDocs(root);
    expect(violations.map((violation) => violation.rule)).toEqual(["label-rewrite-file"]);
  });
});

describe("③ 裸路径", () => {
  test("正文里的仓库内路径要报；标题行、行内代码、已经在链接里的不算", async () => {
    const root = await makeTree({
      ".agents/standards/x.md": [
        "# 判据在 AGENTS.md",
        "",
        "见 packages/zephyr/AGENTS.md 那一节。",
        "见 `packages/zephyr/AGENTS.md`（行内代码，不算）。",
        "见[框架层规则](../../packages/zephyr/AGENTS.md)。",
        "见 how-to-verify.md 的判据。",
        "",
      ].join("\n"),
      "packages/zephyr/AGENTS.md": "# 框架层\n",
    });
    const { violations } = await scanDocs(root);
    const bare = violations.filter((violation) => violation.rule === "bare-path");
    expect(bare.map((violation) => violation.line)).toEqual([3, 6]);
    expect(bare[0]?.why).toContain("packages/zephyr/AGENTS.md");
    expect(bare[1]?.why).toContain("how-to-verify.md");
  });
});

describe("合规样例", () => {
  test("正例文档一处都不红，且扫到的份数说得出", async () => {
    const root = await makeTree({
      "AGENTS.md":
        "# 根\n\n规则见[记录树的布局](./.agents/README.md)，判据见[怎么算验证过](./.agents/standards/how-to-verify.md)。\n",
      ".agents/README.md": "# 记录树\n\n上级是[仓库根规则](../AGENTS.md)。\n",
      ".agents/standards/how-to-verify.md":
        "# 怎么算验证过\n\n词的定义见[记录树](../README.md)。\n",
      "packages/x/notes.md": "# 不在判据范围内的随手笔记\n\n见 [坏的](./没有.md)。\n",
    });
    const { files, violations } = await scanDocs(root);
    expect(violations).toEqual([]);
    // `packages/x/notes.md` 不是 AGENTS.md / README.md，也不在 `.agents/` 下：不进判据。
    expect(files).toBe(3);
  });
});

describe("判据范围", () => {
  test("`.agents/**` 与每份 AGENTS.md / README.md；产物与临时目录不进", () => {
    expect(isScannedDoc(".agents/standards/README.md")).toBe(true);
    expect(isScannedDoc("packages/zephyr/AGENTS.md")).toBe(true);
    expect(isScannedDoc("packages/zephyr/README.md")).toBe(true);
    expect(isScannedDoc("packages/zephyr/notes.md")).toBe(false);
    expect(isScannedDoc("vendor/anything/README.md")).toBe(false);
    expect(isScannedDoc("apps/x/target/README.md")).toBe(false);
    expect(isScannedDoc("devpackages/devkit/node_modules/x/README.md")).toBe(false);
    expect(isScannedDoc("packages/zephyr/src/index.ts")).toBe(false);
  });
});

describe("失败输出", () => {
  test("三行：文件:行 + 那一行原文 + 为什么不行", async () => {
    const root = await makeTree({
      ".agents/standards/x.md": "# 判据\n\n见 [没有的那份](./missing.md)。\n",
    });
    const { violations } = await scanDocs(root);
    const [violation] = violations;
    if (violation === undefined) throw new Error("应当有一条死链");
    const lines = formatViolation(violation).split("\n");
    expect(lines[0]).toBe(".agents/standards/x.md:3  dead-link");
    expect(lines[1]).toBe("    原文 | 见 [没有的那份](./missing.md)。");
    expect(lines[2]).toContain("问题 | 目标不存在：`./missing.md`");
  });
});
