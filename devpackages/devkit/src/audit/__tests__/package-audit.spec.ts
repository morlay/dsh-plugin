// 审计规则的**反向**自测：判据的价值是「跑出来会不会红」，所以这里造**真的夹具包**、真跑 `package-audit.ts` /
// `summarize.ts`，断言「真违规必须红、豁免的面必须不红」。
//
// 为什么不直接调规则函数、塞假的 `FileImports`：这两条判据的实现是扫描 + AST 解析（值边 / 类型边、`../`
// 落在哪个面），假对象会把最容易错的那一层一起假掉。反过来也不行——只读一遍规则说「应该会红」不算证据
// （review 抓到过这种假绿：断言写了个根本不求值的东西）。
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";

/** 逐包扫描脚本（命令；这里按它真实的样子跑）。 */
const PACKAGE_AUDIT = fileURLToPath(new URL("../package-audit.ts", import.meta.url));

/** 汇总脚本（吃逐包 JSON 的 stdin）。 */
const SUMMARIZE = fileURLToPath(new URL("../summarize.ts", import.meta.url));

/** 一个包报告里本文用到的字段。 */
interface PackageReport {
  readonly pkg: string;
  readonly subentryParentImports?: readonly string[];
}

/** 一次子进程的结果。 */
interface RunResult {
  readonly code: number | null;
  readonly out: string;
}

/**
 * 跑一个脚本，收 stdout。
 * @param cwd 工作目录（逐包脚本按 cwd 判一个包）。
 * @param script 脚本绝对路径。
 * @param stdin 喂给 stdin 的内容（汇总脚本用）。
 * @returns 退出码与 stdout。
 */
async function run(cwd: string, script: string, stdin = ""): Promise<RunResult> {
  return await new Promise<RunResult>((resolve, reject) => {
    const child = spawn(process.execPath, [script], { cwd });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, out });
    });
    child.stdin.end(stdin);
  });
}

/**
 * 造一个夹具包：`<root>/<group>/<name>/`。
 *
 * `group` 决定唯一化判据的层归属：**别落在 `zephyr` 上**（那一层共用上游包是设计，判据对它豁免），
 * 否则用例会在「本层豁免」上假绿。
 * @param files 包内相对路径 → 内容。
 * @param root 树根。
 * @returns 包的绝对路径。
 */
async function makePackage(
  files: Record<string, string>,
  root: string,
  name: string,
  group = "agent",
): Promise<string> {
  const dir = join(root, group, name);
  await mkdir(join(dir, "src"), { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name: "@morlay/" + name, private: true, type: "module" }, null, 2) + "\n",
  );
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

/**
 * 造一棵临时夹具树（用例结束即删）。
 * @returns 树的根。
 */
async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "devkit-package-audit-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

/**
 * 跑逐包脚本，取它打出来的那份 JSON 报告。
 * @param dir 包目录。
 */
async function auditPackage(dir: string): Promise<PackageReport> {
  const { code, out } = await run(dir, PACKAGE_AUDIT);
  expect(code, "逐包脚本本身要正常退出：" + out).toBe(0);
  const line = out
    .split("\n")
    .filter((entry) => entry.trim().startsWith("{"))
    .at(-1);
  expect(line, "逐包脚本要打出一行 JSON").toBeDefined();
  return JSON.parse(line ?? "{}") as PackageReport;
}

/**
 * 把若干夹具包的报告喂给汇总器，取汇总输出。
 * @param dirs 夹具包目录。
 */
async function summarize(dirs: readonly string[], root: string): Promise<RunResult> {
  const reports = await Promise.all(dirs.map((dir) => run(dir, PACKAGE_AUDIT)));
  const stdin = reports.flatMap((report) => report.out).join("\n");
  return await run(root, SUMMARIZE, stdin);
}

/**
 * 汇总输出里的唯一化冲突行（`pkg#face` 已被汇总器还原成 `pkg/face`）。
 * @param out 汇总器的 stdout。
 */
function conflictsOf(out: string): string[] {
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("@deepseek-ai/"));
}

describe("① 子入口面禁跨面相对导入", () => {
  // 反向验证：把豁免写成「这条规则不再报」也能变绿——那正是这类改动最容易出的假绿。
  // 所以同一个夹具里放三条同形导入，只有面里（`src/client/`）那条该红。
  test("面里的 `../` 跨面要红；`__tests__` 与 `src/testing/**` 里同一条不红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/b.ts": "export const b = 1;\n",
        "src/client/a.ts": 'import { b } from "../contract/b.ts";\nexport const p = b;\n',
        "src/client/__tests__/a.spec.ts":
          'import { b } from "../../contract/b.ts";\nexport const t = b;\n',
        "src/testing/c.ts": 'import { b } from "../contract/b.ts";\nexport const q = b;\n',
      },
      root,
      "face-fixture",
    );
    const report = await auditPackage(dir);
    expect(report.subentryParentImports).toEqual(["src/client/a.ts  ../contract/b.ts"]);
  }, 30_000);
});

describe("③ 上游包唯一化（值导入方才算 owner）", () => {
  // 断言的是**这条判据自己那行**（`✓` / `✗ … 1 处`），不是汇总器的退出码：夹具世界里没有 remote 认领，
  // 汇总器会因「端点认领差集一个组都没解析出来」而退出 1——那是另一条判据的兜底，与本条无关。
  const OWNERS = "上游包唯一化（同一上游包的同一个面只该有一个本地 owner）";

  // 反向验证：两个**值**导入方必须红。没有这一条，「只认值导入」很容易被实现成「谁都不认」——
  // 那也会让仓库变绿，但判据其实已经死了。
  test("两个值导入方 → 红", async () => {
    const root = await makeRoot();
    const dirs = await Promise.all([
      makePackage(
        { "src/a.ts": 'import { y } from "@deepseek-ai/dsh-dup/host";\nexport const p = y;\n' },
        root,
        "dup-a",
      ),
      makePackage(
        { "src/a.ts": 'import { y } from "@deepseek-ai/dsh-dup/host";\nexport const q = y;\n' },
        root,
        "dup-b",
      ),
    ]);
    const { out } = await summarize(dirs, root);
    expect(conflictsOf(out)).toEqual(["@deepseek-ai/dsh-dup/host  ← @morlay/dup-a, @morlay/dup-b"]);
    expect(out, "这条判据自己要红").toContain("✗ " + OWNERS + "：1 处");
  }, 30_000);

  test("纯 `import type` 不算 owner：值方 + 类型方不红", async () => {
    const root = await makeRoot();
    const dirs = await Promise.all([
      makePackage(
        { "src/a.ts": 'import { y } from "@deepseek-ai/dsh-typed/host";\nexport const p = y;\n' },
        root,
        "typed-value",
      ),
      makePackage(
        {
          "src/a.ts": 'import type { T } from "@deepseek-ai/dsh-typed/host";\nexport type U = T;\n',
        },
        root,
        "typed-only",
      ),
    ]);
    const { out } = await summarize(dirs, root);
    expect(conflictsOf(out)).toEqual([]);
    expect(out, "这条判据自己要绿").toContain("✓ " + OWNERS);
  }, 30_000);

  test("声明面（`/remote`）与纯 util 包不计 owner：多消费者不红", async () => {
    const root = await makeRoot();
    const dirs = await Promise.all([
      makePackage(
        {
          "src/a.ts":
            'import { r } from "@deepseek-ai/dsh-remote-api/remote";\nexport const p = r;\n',
        },
        root,
        "rem-a",
      ),
      makePackage(
        {
          "src/a.ts":
            'import { r } from "@deepseek-ai/dsh-remote-api/remote";\nexport const q = r;\n',
        },
        root,
        "rem-b",
      ),
      makePackage(
        {
          "src/a.ts":
            'import { dshHomePath } from "@deepseek-ai/dsh-home-paths";\nexport const h = dshHomePath;\n',
        },
        root,
        "util-a",
      ),
      makePackage(
        {
          "src/a.ts":
            'import { dshHomePath } from "@deepseek-ai/dsh-home-paths";\nexport const i = dshHomePath;\n',
        },
        root,
        "util-b",
      ),
    ]);
    const { out } = await summarize(dirs, root);
    expect(conflictsOf(out)).toEqual([]);
    expect(out, "这条判据自己要绿").toContain("✓ " + OWNERS);
  }, 30_000);
});
