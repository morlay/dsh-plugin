// **纯工具包白名单的自检**：白名单里的每个包，`src/index.ts` 必须真的是「零宿主依赖」。
//
// 为什么要这条：白名单是「不校验包根值引」的口子，靠人记就是下一次事故——某个包哪天开始
// `import cordis`，白名单还留着它，值引就悄悄把宿主运行时拖进浏览器了，而判据一声不响。
// `devpackages/AGENTS.md` 判据③：「能机械检查的规则必须做成工具，不靠文档约束」。
//
// 三条判据（与 `value-face.ts` 的 `PURE_UTILITY_PACKAGES` 注释同源）：
//   ① 不 import `@deepseek-ai/cordis`（宿主运行期）；
//   ② 不 import `node:`（node 内建）；
//   ③ 不 import 任何其它 `@deepseek-ai/*`（那说明它不是自足的纯工具包）。
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { PURE_UTILITY_PACKAGES } from "../value-face.ts";

/** 仓库根：本文件在 `devpackages/devkit/src/audit/__tests__/` 下。 */
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");

/**
 * 一个上游包在 vendor 里的 `src/index.ts` 源码。
 * @param pkg - 包名（`@deepseek-ai/dsh-brand`）。
 * @returns 源码；找不到时 `undefined`。
 */
async function entryOf(pkg: string): Promise<string | undefined> {
  // vendor 布局：`packages/<group>/<dir>/src/index.ts`，`<dir>` 是包名去 `dsh-` 前缀。
  const dir = pkg.replace("@deepseek-ai/", "").replace(/^dsh-/u, "");
  const root = join(REPO_ROOT, "vendor", "deepseek-harness", "packages");
  const groups = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const group of groups) {
    if (!group.isDirectory()) continue;
    const candidate = join(root, group.name, dir, "src", "index.ts");
    const source = await readFile(candidate, "utf8").catch(() => undefined);
    if (source !== undefined) return source;
  }
  return undefined;
}

/**
 * 一份源码里所有静态 import / export 的说明符。
 * @param source - 源码。
 * @returns 说明符列表。
 */
function specifiersOf(source: string): string[] {
  const found: string[] = [];
  const pattern = /(?:from|import)\s+["\x27]([^"\x27]+)["\x27]/gu;
  for (const match of source.matchAll(pattern)) {
    const specifier = match[1];
    if (specifier !== undefined) found.push(specifier);
  }
  return found;
}

describe("纯工具包白名单的成员必须真的零宿主依赖", () => {
  test("每个成员都能在 vendor 里找到 src/index.ts（找不到 = 白名单条目是错的）", async () => {
    const missing: string[] = [];
    for (const pkg of PURE_UTILITY_PACKAGES) {
      if ((await entryOf(pkg)) === undefined) missing.push(pkg);
    }
    expect(missing, "白名单里这些包在 vendor 里找不到 src/index.ts：" + missing.join(", ")).toEqual([]);
  });

  test("每个成员都不 import cordis / node: / 其它上游包", async () => {
    const offenders: string[] = [];
    for (const pkg of PURE_UTILITY_PACKAGES) {
      const source = await entryOf(pkg);
      if (source === undefined) continue;
      for (const specifier of specifiersOf(source)) {
        const reason =
          specifier === "@deepseek-ai/cordis"
            ? "import 了 cordis（宿主运行期）"
            : specifier.startsWith("node:")
              ? "import 了 node 内建"
              : specifier.startsWith("@deepseek-ai/")
                ? "import 了另一个上游包（不是自足纯工具包）"
                : "";
        if (reason !== "") offenders.push(pkg + "  → " + specifier + "（" + reason + "）");
      }
    }
    expect(offenders, "白名单成员不是零宿主依赖：" + offenders.join("；")).toEqual([]);
  });

  test("白名单非空（空表意味着规则 2 少了这个口子，或有人把成员删光了）", () => {
    expect(PURE_UTILITY_PACKAGES.length, "白名单至少要有一个成员（dsh-brand）").toBeGreaterThan(0);
  });
});
