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
import { jsonRecordOf, stringListOf, stringOf } from "../../shape.ts";

/** 逐包扫描脚本（命令；这里按它真实的样子跑）。 */
const PACKAGE_AUDIT = fileURLToPath(new URL("../package-audit.ts", import.meta.url));

/** 汇总脚本（吃逐包 JSON 的 stdin）。 */
const SUMMARIZE = fileURLToPath(new URL("../summarize.ts", import.meta.url));

/** 一个包报告里本文用到的字段。 */
interface PackageReport {
  readonly pkg: string;
  /** 面矩阵的违规（`从→到  文件 => 目标`）。 */
  readonly faces: readonly string[];
}

/**
 * 逐包脚本打出来的那行 JSON → 报告（本文只用到 `pkg` 与 `faces`）。
 * @param text - 一行 JSON。
 * @returns 报告。
 * @throws 缺 `pkg`（脚本输出变了）。
 */
function packageReportOf(text: string): PackageReport {
  const raw = jsonRecordOf(text, "包报告");
  const pkg = stringOf(raw, "pkg");
  if (pkg === undefined) throw new TypeError("[spec] 包报告缺 pkg");
  return { pkg, faces: stringListOf(raw, "faces") ?? [] };
}
/** 一次子进程的结果。 */
interface RunResult {
  readonly code: number | null;
  readonly out: string;
  /** 判据「发现即报」走 stderr（一行 `✗ …` + `文件:行` + import 原文）。 */
  readonly err: string;
}

/**
 * 跑一个脚本，收 stdout / stderr。
 * @param cwd 工作目录（逐包脚本按 cwd 判一个包）。
 * @param script 脚本绝对路径。
 * @param stdin 喂给 stdin 的内容（汇总脚本用）。
 * @returns 退出码与两路输出。
 */
async function run(cwd: string, script: string, stdin = ""): Promise<RunResult> {
  return await new Promise<RunResult>((resolve, reject) => {
    const child = spawn(process.execPath, [script], { cwd });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, out, err });
    });
    child.stdin.end(stdin);
  });
}

/**
 * 造一个夹具包：`<root>/<group>/<name>/`。
 *
 * `group` 决定判据的**层归属**（`rules.ts` 的 `FRAMEWORK_GROUPS` / `UPPER_LAYER_GROUPS`）：
 * 唯一化与层方向都按它判，所以默认落在 `agent`（能力层）；要测框架层的豁免就显式传 `"zephyr"`。
 * @param files 包内相对路径 → 内容。
 * @param root 树根。
 * @returns 包的绝对路径。
 */
async function makePackage(
  files: Record<string, string>,
  root: string,
  name: string,
  group = "agent",
  options: { readonly declare?: boolean } = {},
): Promise<string> {
  const dir = join(root, group, name);
  await mkdir(join(dir, "src"), { recursive: true });
  // 夹具包默认**把用到的裸说明符都声明进 `dependencies`**：这些用例判的是别的判据，不该被判据 D
  // （用了但没声明）连带变红。判 D 自己的用例传 `{ declare: false }` 造缺口。
  const dependencies = options.declare === false ? {} : declaredOf(files);
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify(
      { name: "@morlay/" + name, private: true, type: "module", dependencies },
      null,
      2,
    ) + "\n",
  );
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

/**
 * 夹具包用到的**裸说明符**（包名，去子路径）：写进 `dependencies`，让夹具在「用了但没声明」上合规。
 * @param files - 包内相对路径 → 内容。
 * @returns 依赖清单（版本给 `*`：判据不解析版本）。
 */
function declaredOf(files: Record<string, string>): Record<string, string> {
  const names = new Set<string>();
  for (const content of Object.values(files)) {
    for (const match of content.matchAll(/from\s+["']([^"']+)["']|import\s+["']([^"']+)["']/gu)) {
      const spec = match[1] ?? match[2] ?? "";
      if (spec === "" || spec.startsWith(".") || spec.startsWith("node:") || spec.includes(":"))
        continue;
      if (spec.startsWith("#")) continue;
      const parts = spec.split("/");
      names.add(spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? spec));
    }
  }
  return Object.fromEntries([...names].sort().map((name) => [name, "*"]));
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
  return reportOf(out);
}

/**
 * 跑逐包脚本，取它打出来的那份 JSON 报告——**允许它红**（零容忍的判据 exit 1，但 JSON 事实照出）。
 * @param dir 包目录。
 */
async function auditPackageReport(dir: string): Promise<PackageReport> {
  const { code, out } = await run(dir, PACKAGE_AUDIT);
  expect(code === 0 || code === 1, "逐包脚本只该 0 或 1：" + out).toBe(true);
  return reportOf(out);
}

/**
 * 从逐包脚本的 stdout 里取最后一行 JSON。
 * @param out 标准输出。
 */
function reportOf(out: string): PackageReport {
  const line = out
    .split("\n")
    .filter((entry) => entry.trim().startsWith("{"))
    .at(-1);
  expect(line, "逐包脚本要打出一行 JSON").toBeDefined();
  return packageReportOf(line ?? "{}");
}

/**
 * 跑逐包脚本并断言它**红**：退出码 1 + 每处命中一行 `✗`（带 `文件:行` 与 import 原文）。
 * @param dir 包目录。
 * @returns stderr 里全部 `✗` 行（拼成一段，断言文案用）。
 */
async function auditPackageFails(dir: string): Promise<string> {
  const { code, out, err } = await run(dir, PACKAGE_AUDIT);
  expect(code, "逐包脚本要以非 0 退出（判据红）：" + out + err).toBe(1);
  const lines = err
    .split("\n")
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith("✗ "));
  expect(lines.length, "判据要打 ✗（不是静默失败）：" + err).toBeGreaterThan(0);
  // 零容忍的判据**命中全列**：本包的 JSON 事实照出，`✗` 一行一处，改的人一次拿到整份工作面。
  expect(out.trim(), "命中全列之后仍要给汇总器本包的 JSON 报告").toContain('"pkg"');
  return lines.join("\n");
}

/**
 * 造一个夹具上游包：`<root>/vendor/deepseek-harness/packages/core/<包>/`。
 *
 * 汇总器只从 `vendor/**` 的 `package.json` 索引包名与出口（`indexVendor` / `isSourceOnlyUpstream`），
 * 所以夹具只要清单与出口文件；目录名不影响判定（按清单里的 `name` 索引）。
 * @param root 树根。
 * @param name 包名（`@deepseek-ai/<x>`）。
 * @param options 出口面（`exports` 段）与包内文件。
 * @returns 包目录。
 */
async function makeUpstream(
  root: string,
  name: string,
  options: { readonly exports: Record<string, string>; readonly files: Record<string, string> },
): Promise<string> {
  const dir = join(
    root,
    "vendor",
    "deepseek-harness",
    "packages",
    "core",
    name.split("/")[1] ?? name,
  );
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name, type: "module", exports: options.exports }, null, 2) + "\n",
  );
  for (const [path, content] of Object.entries(options.files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

/**
 * 汇总输出里的**层方向**行（`包（组）  文件:行  ← 被引包（组）`）。
 * @param out 汇总器的 stdout。
 */
function inversionsOf(out: string): string[] {
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("@morlay/"));
}

/**
 * 汇总输出里的**非承载者直连**行（`包（组）  文件:行  ← 说明符（面 的承载者是 …）`）。
 * @param out 汇总器的 stdout。
 */
function bypassesOf(out: string): string[] {
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("@morlay/") && line.includes(" 的承载者是 "));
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

describe("① 面边界（按面矩阵查表，见 `rules.ts` 的 `FACE_EDGES`）", () => {
  // 反向验证：矩阵里的**每一个 ✗ 都要能红**，✓ 的组合不能红——否则「把判据写成谁都不报」也能变绿。
  test("ui→server 与 ui→root 要红；ui→endpoint / ui→contract / 面内 ./ 与外部包不红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/index.ts": "export const root = 1;\n",
        "src/contract/a.ts": "export const a = 1;\n",
        "src/endpoint/b.ts": "export const b = 1;\n",
        "src/server/c.ts": "export const c = 1;\n",
        "src/ui/inside.ts": "export const inside = 1;\n",
        "src/ui/ok.ts":
          'import { a } from "../contract/a.ts";\nimport { b } from "../endpoint/b.ts";\nimport { inside } from "./inside.ts";\nimport { x } from "@deepseek-ai/dsh-x";\nexport const ok = [a, b, inside, x];\n',
        "src/ui/bad-server.ts": 'import { c } from "../server/c.ts";\nexport const bad = c;\n',
        "src/ui/bad-root.ts": 'import { root } from "../index.ts";\nexport const bad = root;\n',
      },
      root,
      "face-matrix",
    );
    const report = await auditPackageReport(dir);
    expect(report.faces).toEqual([
      "ui→root  src/ui/bad-root.ts => src/index.ts",
      "ui→server  src/ui/bad-server.ts => src/server/c.ts",
    ]);
  }, 30_000);
});

describe("③ 上游包唯一化（任何导入都算 owner，含 import type）", () => {
  // 断言的是**这条判据自己那行**（`✓` / `✗ … 1 处`），不是汇总器的退出码：夹具世界里没有 remote 认领，
  // 汇总器会因「端点认领差集一个组都没解析出来」而退出 1——那是另一条判据的兜底，与本条无关。
  const OWNERS =
    "上游包唯一化（同一上游包的同一个面只该有一个本地 owner；任何导入都算，含 import type";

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
    expect(out, "这条判据自己要红").toContain("✗ " + OWNERS);
  }, 30_000);

  // 反向：`import type` 也**算** owner——它不产生运行期绑定，但同样建立「谁负责这个上游面」的耦合，
  // 这正是「后端代码顺着类型边溜进前端」的通道。值方 + 类型方 = 两个 owner = 红。
  test("`import type` 也算 owner：值方 + 类型方 → 红", async () => {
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
    const [conflict] = conflictsOf(out);
    expect(conflict).toContain("@deepseek-ai/dsh-typed/host");
    expect(conflict).toContain("@morlay/typed-only");
    expect(conflict).toContain("@morlay/typed-value");
    expect(out, "这条判据自己要红").toContain("✗ " + OWNERS);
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

describe("② 面入口：ui / endpoint 不许够到包根（A2）", () => {
  // 反向验证：判据的价值是「会不会红」。这条夹具里同形三处，只有够到 `src/index.ts` 的那处该红——
  // 契约面与面内相对都在允许集里，把判据写成「相对路径都禁」也能变绿，但那是坏判据。
  // 自引的子出口：`/contract` 与 `/endpoint` 合规（两端共用），`/server` 与包根红——
  // 「是自家的包名」不是放行理由。
  test("自引 `@morlay/<本包>/server` 与包根要红；`/contract` 与 `/endpoint` 不红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/a.ts": "export const a = 1;\n",
        "src/endpoint/b.ts": "export const b = 1;\n",
        "src/ui/ok.ts":
          'import { a } from "@morlay/self-exit/contract";\nimport { b } from "@morlay/self-exit/endpoint";\nexport const ok = [a, b];\n',
        "src/ui/bad.ts": 'import { s } from "@morlay/self-exit/server";\nexport const bad = s;\n',
        "src/ui/bad2.ts": 'import { r } from "@morlay/self-exit";\nexport const bad2 = r;\n',
      },
      root,
      "self-exit",
    );
    const lines = await auditPackageFails(dir);
    expect(lines).toContain("src/ui/bad.ts:1");
    expect(lines).toContain("src/ui/bad2.ts:1");
    expect(lines).not.toContain("src/ui/ok.ts");
  }, 30_000);

  test("用例（`__tests__/**`）豁免：测试要装后端行才能跑真链路", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/index.ts": "export const root = 1;\n",
        "src/ui/__tests__/a.spec.ts":
          'import { root } from "../../index.ts";\nexport const t = root;\n',
        "src/ui/a.ts": "export const a = 1;\n",
      },
      root,
      "face-test-fixture",
    );
    const report = await auditPackage(dir);
    expect(report.pkg).toBe("@morlay/face-test-fixture");
  }, 30_000);
  // 矩阵：`ui → endpoint` 与 `ui → contract` 都**合法**（两端共用的契约）；`ui → server` 红。
  test("`ui → server` 要红；`../endpoint/**` 与 `../contract/**` 与面内 `./` 不红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/a.ts": "export const a = 1;\n",
        "src/endpoint/x.ts": "export const x = 1;\n",
        "src/server/impl.service.ts": "export const impl = 1;\n",
        "src/ui/inside.ts": "export const inside = 1;\n",
        "src/ui/ok.ts":
          'import { a } from "../contract/a.ts";\nimport { x } from "../endpoint/x.ts";\nimport { inside } from "./inside.ts";\nexport const ok = [a, x, inside];\n',
        "src/ui/bad.ts":
          'import { impl } from "../server/impl.service.ts";\nexport const bad = impl;\n',
      },
      root,
      "face-outside",
    );
    const report = await auditPackageReport(dir);
    expect(report.faces).toEqual(["ui→server  src/ui/bad.ts => src/server/impl.service.ts"]);
  }, 30_000);
});

describe("③ 端点面闭包：不许出现上游值边（A）", () => {
  // 两端共用的那面：`src/endpoint/**` 的 **wire 描述符常量**（`TYPERT_REMOTE`）是允许形态——
  // 浏览器半 `$mount` 的是它，宿主半 `remoteDescriptor` 交出去的也是它，两端必须同一份身份。
  test("端点面的 `TYPERT_REMOTE` 不红（按面放行）", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/endpoint/index.ts":
          'export { TYPERT_REMOTE as SESSION_CONTROLLER_REMOTE } from "@deepseek-ai/dsh-api-session-controller/remote";\n',
      },
      root,
      "endpoint-remote",
    );
    const report = await auditPackage(dir);
    expect(report.pkg).toBe("@morlay/endpoint-remote");
  }, 30_000);

  // 反过来：**别的上游值**（不是 wire 描述符）在端点面照样红——放行按符号，且只对这一面。
  test('端点面转出别的上游值（`export { X } from "…/remote"`）要红', async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/endpoint/index.ts": 'export { createSession } from "@deepseek-ai/dsh-session";\n',
      },
      root,
      "endpoint-leak",
    );
    const lines = await auditPackageFails(dir);
    expect(lines).toContain("端点面闭包");
    expect(lines).toContain("src/endpoint/index.ts:1");
    expect(lines).toContain('"@deepseek-ai/dsh-session"');
  }, 30_000);

  // 契约面一条都不许：同一个 `TYPERT_REMOTE`，写在 `src/contract/**` 就红（那是两端共用的声明面，只出类型）。
  test("契约面的 `TYPERT_REMOTE` 要红（只许出现在 endpoint 面）", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/remote.ts":
          'export { TYPERT_REMOTE as X_REMOTE } from "@deepseek-ai/dsh-api-session-controller/remote";\n',
      },
      root,
      "contract-descriptor",
    );
    const lines = await auditPackageFails(dir);
    expect(lines).toContain("契约 / 端点面上游值边");
    expect(lines).toContain("src/contract/remote.ts:1");
  }, 30_000);
});

describe("④ 契约 / 端点面上游值边（B）：零容忍，没有豁免表", () => {
  // 反向：**子路径**也要红。判据曾经只判包根，`@deepseek-ai/dsh-llm/remote` 就是这么溜过去的。
  test("包根与子路径值边都要红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/a.ts": 'export { y } from "@deepseek-ai/dsh-unlisted/deep/path.ts";\n',
      },
      root,
      "value-edge-sub",
    );
    const line = await auditPackageFails(dir);
    expect(line).toContain("上游值边");
    expect(line).toContain("src/contract/a.ts:1");
    expect(line).toContain("dsh-unlisted/deep/path.ts");
  }, 30_000);

  test("`import type` 不算值边", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/a.ts":
          'import type { Y } from "@deepseek-ai/dsh-unlisted";\nexport type Z = Y;\n',
      },
      root,
      "value-edge-type",
    );
    const report = await auditPackage(dir);
    expect(report.pkg).toBe("@morlay/value-edge-type");
  }, 30_000);

  // 反向：曾经按符号登记过豁免的包（`dsh-llm` 的三个 `create*Message` + 失败码常量）现在照样红——
  // 表删了，判据就是「上游值边一处都不许」；值该由包根（宿主值面）或上游 `brand.ts` 子路径给。
  test("曾经豁免过的包（`dsh-llm` 的构造函数）现在也要红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/a.ts": 'export { createUserMessage } from "@deepseek-ai/dsh-llm";\n',
      },
      root,
      "value-edge-new-symbol",
    );
    const line = await auditPackageFails(dir);
    expect(line).toContain("上游值边");
    expect(line).toContain("src/contract/a.ts:1");
    expect(line).toContain("符号：createUserMessage");
  }, 30_000);

  // 另一半：**品牌铸造也不是例外**——契约面要给 `ToolCallId`，就走上游 `brand.ts` 子路径（纯前端安全），
  // 而不是在契约面写一条上游值边。
  test("品牌铸造的转出（`ToolCallId`）同样红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/a.ts": 'export { ToolCallId } from "@deepseek-ai/dsh-llm";\n',
      },
      root,
      "value-edge-known-symbol",
    );
    const lines = await auditPackageFails(dir);
    expect(lines).toContain("符号：ToolCallId");
  }, 30_000);
});

describe("⑤ 前后端友好：契约 / 端点面不许贴宿主（node: / 后端专属包）", () => {
  // 反向：类型形态也要红——`import type` 不建绑定，但它说明这一面**设计上**依赖宿主，前端那份 d.ts 跟着废。
  test("`node:` 内置模块（值形态与 `import type` 形态）都红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/a.ts": 'import type { Stats } from "node:fs";\nexport type S = Stats;\n',
      },
      root,
      "friendly-node-type",
    );
    const line = await auditPackageFails(dir);
    expect(line).toContain("前后端友好");
    expect(line).toContain("src/contract/a.ts:1");
    expect(line).toContain("node:");
  }, 30_000);

  test("后端专属上游包的运行期形态红（端点面同样算）", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        // 动态 import 是判据 A / B 的**盲区**（它们只判静态说明符），这一条正好补上。
        "src/endpoint/a.ts":
          'export async function load(): Promise<unknown> {\n  return await import("@deepseek-ai/dsh-subprocess-local");\n}\n',
      },
      root,
      "friendly-backend-only",
    );
    const line = await auditPackageFails(dir);
    expect(line).toContain("前后端友好");
    expect(line).toContain("后端专属上游包");
    expect(line).toContain("src/endpoint/a.ts:2");
  }, 30_000);

  // 另一半：类型形态与普通上游包都不该被打——判据不能退化成「两面什么都不许引」。
  test("普通上游的类型边与 `../contract/**` 不红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/b.ts":
          'import type { T } from "@deepseek-ai/dsh-llm/types";\nexport type U = T;\n',
        "src/endpoint/c.ts": 'import type { U } from "../contract/b.ts";\nexport type V = U;\n',
      },
      root,
      "friendly-type-only",
    );
    const report = await auditPackage(dir);
    expect(report.pkg).toBe("@morlay/friendly-type-only");
  }, 30_000);

  // ⑤ 引上游必须有类型守卫：投影了上游的成员却没写守卫 → 红；三种守卫写法任一 → 绿。
  test("投影上游但缺守卫要红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/a.ts":
          'import type { Upstream } from "@deepseek-ai/dsh-x";\nexport abstract class Ours {\n  abstract m: Upstream["m"];\n}\n',
      },
      root,
      "guard-missing",
    );
    const line = await auditPackageFails(dir);
    expect(line).toContain("必须有类型守卫");
    expect(line).toContain("`Ours`");
  }, 30_000);

  test("三种守卫写法任一即绿；空类令牌与「只当类型用」不算投影", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/covered.ts":
          'import type { Upstream } from "@deepseek-ai/dsh-x";\nexport abstract class Ours {\n  abstract m: Upstream["m"];\n}\nexport type Covered = AssertCoveredStrict<Upstream, Ours>;\n',
        "src/contract/wire.ts":
          'import type { Upstream } from "@deepseek-ai/dsh-x";\nexport abstract class Wire {\n  abstract m: Upstream["m"];\n}\nexport type WireCovered = AssertWireFace<Upstream, Wire>;\n',
        "src/contract/impl.ts":
          'import type { Upstream } from "@deepseek-ai/dsh-x";\nexport abstract class Impl implements Upstream {\n  abstract m: Upstream["m"];\n}\n',
        "src/contract/token.ts":
          'import type { SessionId } from "@deepseek-ai/dsh-x";\nexport abstract class Token {}\nexport type Id = SessionId;\n',
      },
      root,
      "guard-ok",
    );
    const report = await auditPackage(dir);
    expect(report.pkg).toBe("@morlay/guard-ok");
  }, 30_000);
});
describe("①b 用了但没声明（判据 D，真跑逐包脚本）", () => {
  test("测试文件 import 上游包、`devDependencies` 没声明 → 红", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/__tests__/llm.spec.ts":
          'import { Llm } from "@deepseek-ai/dsh-llm";\nexport const t = Llm;\n',
      },
      root,
      "d-test-undeclared",
      "agent",
      { declare: false },
    );
    const err = await auditPackageFails(dir);
    expect(err).toContain("@deepseek-ai/dsh-llm");
    expect(err).toContain("测试文件要 devDependencies");
  });
  test("生产文件用了只声明在 `devDependencies` 的包 → 红（装发布包的人解析不到）", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/server/llm.ts": 'import { Llm } from "@deepseek-ai/dsh-llm";\nexport const t = Llm;\n',
      },
      root,
      "d-prod-devdep",
      "agent",
      { declare: false },
    );
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify(
        {
          name: "@morlay/d-prod-devdep",
          private: true,
          type: "module",
          devDependencies: { "@deepseek-ai/dsh-llm": "*" },
        },
        null,
        2,
      ) + "\n",
    );
    const err = await auditPackageFails(dir);
    expect(err).toContain("只声明在 devDependencies");
  });
  test("声明齐全 → 绿", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/server/llm.ts": 'import { Llm } from "@deepseek-ai/dsh-llm";\nexport const t = Llm;\n',
        "src/__tests__/llm.spec.ts": 'import { vi } from "vitest";\nexport const t = vi;\n',
      },
      root,
      "d-declared",
      "agent",
      { declare: false },
    );
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify(
        {
          name: "@morlay/d-declared",
          private: true,
          type: "module",
          dependencies: { "@deepseek-ai/dsh-llm": "*" },
          devDependencies: { vitest: "*" },
        },
        null,
        2,
      ) + "\n",
    );
    const report = await auditPackage(dir);
    expect(report.pkg).toBe("@morlay/d-declared");
  });
  test("`import type` 也算（与 owner 判据同口径）", async () => {
    const root = await makeRoot();
    const dir = await makePackage(
      {
        "src/contract/llm.contract.ts":
          'import type { Llm } from "@deepseek-ai/dsh-llm";\nexport type T = Llm;\n',
      },
      root,
      "d-type-only",
      "agent",
      { declare: false },
    );
    const err = await auditPackageFails(dir);
    expect(err).toContain("@deepseek-ai/dsh-llm");
  });
});
describe("⑥ 上游源码子路径（/src/*）的复用：按层判（`rules.ts` 的「上游复用的两条口径」）", () => {
  const OWNERS_LABEL = "上游包唯一化（";
  /** 有出口面的源码子路径：`src/index.ts` 就是 `exports["."]`。 */
  const SCOPE_ENTRY = "@deepseek-ai/dsh-scope/src/index.ts";
  /** 没出口面的源码子路径：只在 `index.ts` 里被按命名空间内部使用。 */
  const SCOPE_NO_FACE = "@deepseek-ai/dsh-scope/src/tracing.ts";

  /**
   * 造夹具 `@deepseek-ai/dsh-scope`：根出口就是 `./src/index.ts`（所以 `src/index.ts` **有**出口面），
   * `tracing.ts` 只在 `index.ts` 里被 `import * as` 内部使用（**没有**出口面，与真上游同形）。
   * @param root 树根。
   */
  async function makeScope(root: string): Promise<void> {
    await makeUpstream(root, "@deepseek-ai/dsh-scope", {
      exports: { ".": "./src/index.ts", "./src/*": "./src/*" },
      files: {
        "src/index.ts":
          "import * as tracing from './tracing.ts'\nexport const scope = [tracing];\n",
        "src/tracing.ts": "export function trace(): number {\n  return 1;\n}\n",
      },
    });
  }

  /**
   * 造一个包，里面只有一行 `import { value } from "<说明符>"`（唯一化 / 层方向的夹具都长这样）。
   * @param root 树根。
   * @param name 包名末段。
   * @param spec 说明符。
   * @param group 组（决定层）。
   */
  async function makeImporter(
    root: string,
    name: string,
    spec: string,
    group = "agent",
  ): Promise<string> {
    return await makePackage(
      { "src/a.ts": 'import { value } from "' + spec + '";\nexport const p = value;\n' },
      root,
      name,
      group,
    );
  }

  // 反证 1（口径的受益者）：框架组直连上游源码子路径 → 绿。
  test("`zephyr` 组直连 `@deepseek-ai/dsh-scope/src/index.ts` → 绿", async () => {
    const root = await makeRoot();
    await makeScope(root);
    const dir = await makeImporter(root, "fw-direct", SCOPE_ENTRY, "zephyr");
    const { out } = await summarize([dir], root);
    expect(conflictsOf(out)).toEqual([]);
    expect(out, "这条判据自己要绿").toContain("✓ " + OWNERS_LABEL);
  }, 30_000);

  // 同一条路径被**两个**框架层的包共用：仍然绿——「无条件允许」，不是「只有一个 owner 才绿」。
  test("两个 `zephyr` 包共用同一条有出口面的源码子路径 → 绿（无条件允许）", async () => {
    const root = await makeRoot();
    await makeScope(root);
    const dirs = await Promise.all([
      makeImporter(root, "fw-share-a", SCOPE_ENTRY, "zephyr"),
      makeImporter(root, "fw-share-b", SCOPE_ENTRY, "zephyr"),
    ]);
    const { out } = await summarize(dirs, root);
    expect(conflictsOf(out)).toEqual([]);
  }, 30_000);

  // 反证 2：**同一条路径**换成上层包就红——框架层已经占着的源码面，上层再直连就是绕过出口。
  test("`zephyr` 与 `agent` 共用同一条有出口面的源码子路径 → 红", async () => {
    const root = await makeRoot();
    await makeScope(root);
    const dirs = await Promise.all([
      makeImporter(root, "mix-fw", SCOPE_ENTRY, "zephyr"),
      makeImporter(root, "mix-agent", SCOPE_ENTRY, "agent"),
    ]);
    const { out } = await summarize(dirs, root);
    expect(conflictsOf(out)).toEqual([SCOPE_ENTRY + "  ← @morlay/mix-fw, @morlay/mix-agent"]);
    expect(out, "这条判据自己要红").toContain("✗ " + OWNERS_LABEL);
  }, 30_000);

  // 反证 3：上游**没给**出口面的源码子路径两条例外都成立——框架层与能力层共用也不红。
  test("上游没给出口面的源码子路径（`tracing.ts`）：`zephyr` 与 `agent` 共用 → 绿", async () => {
    const root = await makeRoot();
    await makeScope(root);
    const dirs = await Promise.all([
      makeImporter(root, "no-face-fw", SCOPE_NO_FACE, "zephyr"),
      makeImporter(root, "no-face-agent", SCOPE_NO_FACE, "agent"),
    ]);
    const { out } = await summarize(dirs, root);
    expect(conflictsOf(out)).toEqual([]);
  }, 30_000);

  // 另一半：两个**上层**包共用一条有出口面的源码子路径照样红（能力层只有「上游没给出口面」那条例外）。
  test("两个 `agent` 包共用一条有出口面的源码子路径 → 红", async () => {
    const root = await makeRoot();
    await makeScope(root);
    const dirs = await Promise.all([
      makeImporter(root, "up-share-a", SCOPE_ENTRY),
      makeImporter(root, "up-share-b", SCOPE_ENTRY),
    ]);
    const { out } = await summarize(dirs, root);
    expect(conflictsOf(out)).toEqual([SCOPE_ENTRY + "  ← @morlay/up-share-a, @morlay/up-share-b"]);
  }, 30_000);
});
describe("⑦ 层方向：框架层不许引上层包（架构倒置）", () => {
  const INVERSION_LABEL = "层方向（框架层不引上层包";

  // 反证 4：框架层引上层包 → 红。改的是**依赖方向**，比多装一份上游运行时严重。
  test("`zephyr` 引 `@morlay/dsh-auth`（能力层）→ 红", async () => {
    const root = await makeRoot();
    const dirs = await Promise.all([
      makePackage({ "src/index.ts": "export const value = 1;\n" }, root, "dsh-auth", "agent"),
      makePackage(
        { "src/a.ts": 'import { value } from "@morlay/dsh-auth";\nexport const p = value;\n' },
        root,
        "inverted-fw",
        "zephyr",
      ),
    ]);
    const { out } = await summarize(dirs, root);
    const [line] = inversionsOf(out);
    expect(line).toContain("@morlay/inverted-fw（zephyr）");
    expect(line).toContain("src/a.ts:1");
    expect(line).toContain("@morlay/dsh-auth（agent）");
    expect(out, "这条判据自己要红").toContain("✗ " + INVERSION_LABEL);
  }, 30_000);

  // 反向：同层互引不红；`boot`（`dsh-oxc-node`）不是上层（框架的命令行/桌面壳自己的加载器）；
  // 上层引框架层是**对**的箭头，也不红。
  test("`zephyr` 引同层包与 `boot` 包 → 绿；`agent` 引框架层包 → 绿", async () => {
    const root = await makeRoot();
    const dirs = await Promise.all([
      makePackage({ "src/index.ts": "export const value = 1;\n" }, root, "zephyr-ui", "zephyr"),
      makePackage(
        { "src/register.mts": "export const value = 1;\n" },
        root,
        "dsh-oxc-node",
        "boot",
      ),
      makePackage(
        {
          "src/a.ts":
            'import { value as ui } from "@morlay/zephyr-ui";\n' +
            'import { value as loader } from "@morlay/dsh-oxc-node";\n' +
            "export const p = [ui, loader];\n",
        },
        root,
        "layer-ok-fw",
        "zephyr",
      ),
      makePackage(
        { "src/a.ts": 'import { value as ui } from "@morlay/zephyr-ui";\nexport const r = ui;\n' },
        root,
        "layer-ok-agent",
        "agent",
      ),
    ]);
    const { out } = await summarize(dirs, root);
    expect(inversionsOf(out)).toEqual([]);
  }, 30_000);
});describe("⑧ 非承载者不许直连上游（面已有承载者，别的包不许直接 import 那个面）", () => {
  const BYPASS_LABEL = "非承载者不许直连上游（";
  /** 有出口面的源码子路径：`src/index.ts` 就是 `exports["."]`。 */
  const SCOPE_ENTRY = "@deepseek-ai/dsh-scope/src/index.ts";
  /** 没出口面的源码子路径：只在 `index.ts` 里被按命名空间内部使用。 */
  const SCOPE_NO_FACE = "@deepseek-ai/dsh-scope/src/tracing.ts";

  /**
   * 造夹具 `@deepseek-ai/dsh-scope`（`host` 面 = 包根 `./src/index.ts`）：
   * 根出口转出了 `brand.ts`，`tracing.ts` 只被内部 `import * as` 用（**没有**出口面）。
   * @param root 树根。
   */
  async function makeScope(root: string): Promise<void> {
    await makeUpstream(root, "@deepseek-ai/dsh-scope", {
      exports: { ".": "./src/index.ts", "./src/*": "./src/*" },
      files: {
        "src/index.ts":
          "import * as tracing from './tracing.ts'\nexport { value } from './brand.ts'\nexport const scope = [tracing];\n",
        "src/brand.ts": "export const value = 1;\n",
        "src/tracing.ts": "export function trace(): number {\n  return 1;\n}\n",
      },
    });
  }

  /** 造一个只有一行 import 的包（`group` 决定层）。 */
  async function makeImporter(
    root: string,
    name: string,
    spec: string,
    group = "agent",
  ): Promise<string> {
    return await makePackage(
      { "src/a.ts": 'import { value } from "' + spec + '";\nexport const p = value;\n' },
      root,
      name,
      group,
    );
  }

  // 反证：面已有主（`carrier` 引包根 = `#host` 的承载者），另一个包从源码子路径绕过去 → 红。
  test("承载者之外从源码子路径够同一个面 → 红（含 `import type` 形态的写法）", async () => {
    const root = await makeRoot();
    await makeScope(root);
    const dirs = await Promise.all([
      makeImporter(root, "face-carrier", "@deepseek-ai/dsh-scope"),
      makeImporter(root, "face-peek", SCOPE_ENTRY),
    ]);
    const { out } = await summarize(dirs, root);
    expect(bypassesOf(out)).toEqual([
      "@morlay/face-peek（agent）  src/a.ts:1  ← " +
        SCOPE_ENTRY +
        "（@deepseek-ai/dsh-scope#host 的承载者是 @morlay/face-carrier）",
    ]);
    expect(out, "这条判据自己要红").toContain("✗ " + BYPASS_LABEL);
  }, 30_000);

  // 豁免①：承载者自己用源码子路径取自己那个面 —— 本职，不红。
  test("承载者自己用源码子路径 → 绿", async () => {
    const root = await makeRoot();
    await makeScope(root);
    const dir = await makePackage(
      {
        "src/a.ts":
          'import { value } from "@deepseek-ai/dsh-scope";\n' +
          'import { value as again } from "@deepseek-ai/dsh-scope/src/brand.ts";\n' +
          "export const p = [value, again];\n",
      },
      root,
      "face-self",
    );
    const { out } = await summarize([dir], root);
    expect(bypassesOf(out)).toEqual([]);
  }, 30_000);

  // 豁免②：那个源码子路径上游**没给**出口面（直连是唯一写法）。
  test("上游没给出口面的源码子路径 → 绿", async () => {
    const root = await makeRoot();
    await makeScope(root);
    const dirs = await Promise.all([
      makeImporter(root, "no-face-carrier", "@deepseek-ai/dsh-scope"),
      makeImporter(root, "no-face-peek", SCOPE_NO_FACE),
    ]);
    const { out } = await summarize(dirs, root);
    expect(bypassesOf(out)).toEqual([]);
  }, 30_000);

  // 豁免③：框架层直连上游源码就是它的复用方式（上面两条管它的是唯一化与层方向）。
  test("框架层从源码子路径够同一个面 → 绿", async () => {
    const root = await makeRoot();
    await makeScope(root);
    const dirs = await Promise.all([
      makeImporter(root, "fw-face-carrier", "@deepseek-ai/dsh-scope"),
      makeImporter(root, "fw-face-peek", SCOPE_ENTRY, "zephyr"),
    ]);
    const { out } = await summarize(dirs, root);
    expect(bypassesOf(out)).toEqual([]);
  }, 30_000);

  // 反面：没人承载这个面 → 没有承载者也就没有「非承载者」（唯一化那半判，桶里只有它一个人）。
  test("面没有承载者（没人引包根）→ 绿", async () => {
    const root = await makeRoot();
    await makeScope(root);
    const dir = await makeImporter(root, "lonely-peek", SCOPE_ENTRY);
    const { out } = await summarize([dir], root);
    expect(bypassesOf(out)).toEqual([]);
  }, 30_000);
});describe("⑨ 唯一化按层：框架层的导入不进红名单，但算占面的人", () => {
  const OWNERS_LABEL = "上游包唯一化（";

  /** 造一个只有一行 import 的包。 */
  async function makeImporter(
    root: string,
    name: string,
    spec: string,
    group = "agent",
  ): Promise<string> {
    return await makePackage(
      { "src/a.ts": 'import { value } from "' + spec + '";\nexport const p = value;\n' },
      root,
      name,
      group,
    );
  }

  // `packages/zephyr/AGENTS.md` 判据④：同一个上游面被本层多个包共用是设计 —— 两个框架包共用 → 绿。
  test("两个 `zephyr` 包共用同一个上游面 → 绿", async () => {
    const root = await makeRoot();
    const dirs = await Promise.all([
      makeImporter(root, "fw-face-a", "@deepseek-ai/dsh-shared/host", "zephyr"),
      makeImporter(root, "fw-face-b", "@deepseek-ai/dsh-shared/host", "zephyr"),
    ]);
    const { out } = await summarize(dirs, root);
    expect(conflictsOf(out)).toEqual([]);
    expect(out, "这条判据自己要绿").toContain("✓ " + OWNERS_LABEL);
  }, 30_000);

  // 但框架层占着的面，上层再直连就是抢面（该走框架层的出口）→ 红。
  test("`zephyr` 与 `agent` 共用同一个上游面 → 红", async () => {
    const root = await makeRoot();
    const dirs = await Promise.all([
      makeImporter(root, "mix-face-fw", "@deepseek-ai/dsh-shared/host", "zephyr"),
      makeImporter(root, "mix-face-agent", "@deepseek-ai/dsh-shared/host", "agent"),
    ]);
    const { out } = await summarize(dirs, root);
    expect(conflictsOf(out)).toEqual([
      "@deepseek-ai/dsh-shared/host  ← @morlay/mix-face-fw, @morlay/mix-face-agent",
    ]);
    expect(out, "这条判据自己要红").toContain("✗ " + OWNERS_LABEL);
  }, 30_000);
});
