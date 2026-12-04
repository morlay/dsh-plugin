#!/usr/bin/env node
// **汇总器**：读 `pnpm -r exec dsh-audit-package` 打出来的逐包 JSON，输出三条判据的结果；
// `--write` 时把「声明未用」的依赖直接从各包 `package.json` 删掉（原 `trim-deps` 的职责，已收敛进来）。
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { jsonRecordOf, recordOfOrUndefined, stringListOf, stringOf } from "../shape.ts";
import {
  assemblyGapOf,
  capabilityOf,
  layerOf,
  ourAssemblyOf,
  pluginRowsOf,
  type OurRow,
  type UpstreamRow,
} from "./assembly-rows.ts";
import { exceptionSets } from "./assembly-exceptions.ts";
import { catalogOf, catalogOwnershipViolationsOf } from "./catalog-ownership.ts";
import {
  isArchitectureInversion,
  isFrameworkGroup,
  isSourceReuseAllowed,
  isUpstreamSourceSpecifier,
  packageNameOf,
  upstreamFaceOfSource,
} from "./rules.ts";
import {
  assemblyFactsOf,
  buildUpstreamIndex,
  ENTRY_SERVICE_PROVIDE,
  ENTRY_SERVICE_ROW,
  installedOf,
  missingClaimsOf,
  resolveUpstreamSpecifier,
  type ProvideEdge,
  type ProvideList,
  type ProvideRemoval,
  type RemoteClaim,
  type RemoteClassFact,
  type RemoteDemand,
} from "./remote-claims.ts";

/** 一处包导入事实（说明符 + 出处）：层方向与非承载者直连两条判据的原料。 */
interface MorlayImport {
  /** 说明符原文（`@morlay/<包>[/子路径]` 或 `@deepseek-ai/<包>[/子路径]`）。 */
  readonly spec: string;
  /** 出处（`文件:行`，相对包目录）。 */
  readonly at: string;
}

/** 一条未用依赖。 */
interface UnusedDep {
  readonly name: string;
  readonly section: "dependencies" | "devDependencies" | "peerDependencies";
}

interface PackageReport {
  readonly pkg: string;
  readonly dir: string;
  readonly group: string;
  readonly faces: readonly string[];
  readonly upstreams: readonly string[];
  readonly unused: readonly UnusedDep[];
  /** 扩展包（`agent-ex`）的越界：入口越界与扩展之间的互相依赖。 */
  readonly exViolations?: readonly string[];
  /** 子入口面里以 `../` 开头的导入（面纪律：只许 `./` 与包名/出口）。 */
  /** deps 键里的 `"remote.xxx"` 字面量（判据见 `dynamic-face.ts` 的 `remoteNamespaceKey`）。 */
  readonly remoteLiterals?: readonly string[];
  /** `publishConfig.exports` 漏掉的顶层出口键（整体替换语义，漏一个就是发布包少一个面）。 */
  readonly publishExportGaps?: readonly string[];
  /** 发布包的 `prepublishOnly` 缺省或没调 `devkit build`（发布时忘了构建）。 */
  readonly publishHookProblems?: readonly string[];
  /** 值边（`import` / 再导出 / `import()`）碰到的上游包：上游装配差集的原料。 */
  readonly upstreamValues?: readonly string[];
  /** 生产代码里 `@morlay/*` 的每一处导入（说明符 + `文件:行`）：层方向判据的原料。 */
  readonly morlayImports?: readonly MorlayImport[];
  /** 生产代码里 `@deepseek-ai/*` 的每一处导入（说明符 + `文件:行`）：非承载者直连判据的原料。 */
  readonly upstreamImports?: readonly MorlayImport[];
  /** 端点认领差集的原料：认领者（自研端点行 / descriptor 行 / HTTP 路由行）。 */
  readonly remoteClaims?: readonly RemoteClaim[];
  /** 浏览器半会调的组（契约面的 `@RemoteGroup`，以及上游 remote 出口的说明符）。 */
  readonly remoteDemands?: readonly RemoteDemand[];
  readonly remoteEdges?: readonly ProvideEdge[];
  readonly remoteLists?: readonly ProvideList[];
  readonly remoteRemovals?: readonly ProvideRemoval[];
  /** 类表：解析「`@RemoteGroup()` 无名」那些行的组名（组名常写在另一个包的契约类上）。 */
  readonly remoteClasses?: readonly RemoteClassFact[];
  /** 解析不出来的（组名、基类、清单名）：**不能当通过**。 */
  readonly remoteUnknown?: readonly string[];
  /** 本包的转出事实（追链原料之一）。 */
  readonly reexports?: readonly {
    pkg: string;
    file: string;
    exported: string;
    local: string;
    spec: string;
  }[];
  /** 本包的出口映射（追链原料之二：`@morlay/x/server` 是哪个文件的入口）。 */
  readonly exportEntries?: readonly { pkg: string; subpath: string; file: string }[];
  /** 认领只拿到本地名的那些（本层用全仓追链索引追到上游产物）。 */
  readonly remotePendingMounts?: readonly {
    local: string;
    specifier: string;
    row: string;
    file: string;
  }[];

  /** 没有 `src/` 的配置/壳包：不参与源码类判据。 */
  readonly skipped?: boolean;
}

/**
 * 读完 stdin（`pnpm -r exec` 把每个包的 JSON 一行行写进来）。
 * @param stream - 可读流（`process.stdin`）。
 * @returns 全文。
 */
async function readStdinOf(
  stream: NodeJS.ReadableStream & { setEncoding?: unknown },
): Promise<string> {
  const chunks: string[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? chunk : String(chunk));
  }
  return chunks.join("");
}

/**
 * `pnpm -r exec` 打的一行 JSON → 包报告（外部形状：字段逐个判）。
 * @param line - 一行 JSON。
 * @returns 包报告。
 * @throws 形状不对（`package-audit.ts` 的输出变了）。
 */
function packageReportOf(line: string): PackageReport {
  const raw = jsonRecordOf(line, "包报告");
  const pkg = stringOf(raw, "pkg");
  const dir = stringOf(raw, "dir");
  if (pkg === undefined || dir === undefined) {
    throw new TypeError("[devkit] 包报告缺 pkg / dir");
  }
  return {
    ...raw,
    pkg,
    dir,
    group: stringOf(raw, "group") ?? "",
    faces: stringListOf(raw, "faces") ?? [],
    upstreams: stringListOf(raw, "upstreams") ?? [],
    upstreamValues: stringListOf(raw, "upstreamValues") ?? [],
    morlayImports: morlayImportsOf(raw["morlayImports"]),
    upstreamImports: morlayImportsOf(raw["upstreamImports"]),
    reexports: reexportsOf(raw["reexports"]),
    exportEntries: exportEntriesOf(raw["exportEntries"]),
    remotePendingMounts: pendingMountsOf(raw["remotePendingMounts"]),
    unused: unusedOf(raw["unused"]),
  };
}

/**
 * 转出表（每项 `{ name, spec }`）。
 * @param value - 读到的值。
 * @returns 表（形状不对的项丢掉）。
 */
/**
 * 挂载认领只拿到本地名的那些（每项 `{ local, row, file }`）。
 * @param value - 读到的值。
 * @returns 列表（形状不对的项丢掉）。
 */
function pendingMountsOf(
  value: unknown,
): readonly { local: string; specifier: string; row: string; file: string }[] {
  if (!Array.isArray(value)) return [];
  const out: { local: string; specifier: string; row: string; file: string }[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const local = stringOf(item, "local");
    const specifier = stringOf(item, "specifier");
    const row = stringOf(item, "row");
    const file = stringOf(item, "file");
    if (local !== undefined && specifier !== undefined && row !== undefined && file !== undefined)
      out.push({ local, specifier, row, file });
  }
  return out;
}

/**
 * 转出事实（每项 `{ pkg, file, exported, local, spec }`）。
 * @param value - 读到的值。
 * @returns 表（形状不对的项丢掉）。
 */
function reexportsOf(value: unknown): readonly {
  pkg: string;
  file: string;
  exported: string;
  local: string;
  spec: string;
}[] {
  if (!Array.isArray(value)) return [];
  const out: { pkg: string; file: string; exported: string; local: string; spec: string }[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const pkg = stringOf(item, "pkg");
    const file = stringOf(item, "file");
    const exported = stringOf(item, "exported");
    const local = stringOf(item, "local");
    const spec = stringOf(item, "spec");
    if (
      pkg !== undefined &&
      file !== undefined &&
      exported !== undefined &&
      local !== undefined &&
      spec !== undefined
    )
      out.push({ pkg, file, exported, local, spec });
  }
  return out;
}

/**
 * 出口映射（每项 `{ pkg, subpath, file }`）。
 * @param value - 读到的值。
 * @returns 表（形状不对的项丢掉）。
 */
function exportEntriesOf(value: unknown): readonly { pkg: string; subpath: string; file: string }[] {
  if (!Array.isArray(value)) return [];
  const out: { pkg: string; subpath: string; file: string }[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const pkg = stringOf(item, "pkg");
    const subpath = stringOf(item, "subpath");
    const file = stringOf(item, "file");
    if (pkg !== undefined && subpath !== undefined && file !== undefined) out.push({ pkg, subpath, file });
  }
  return out;
}

/**
 * 导入事实列表（每项 `{ spec, at }`；逐包脚本已经把「生产代码」筛过了）。
 * @param value - 读到的值。
 * @returns 列表（形状不对的项丢掉，不让一处脏数据卡住整份报告）。
 */
function morlayImportsOf(value: unknown): readonly MorlayImport[] {
  if (!Array.isArray(value)) return [];
  const out: MorlayImport[] = [];
  for (const item of value) {
    const spec = stringOf(item, "spec");
    const at = stringOf(item, "at");
    if (spec === undefined || at === undefined) continue;
    out.push({ spec, at });
  }
  return out;
}

/**
 * 未用依赖列表（每项 `{ name, section }`）。
 * @param value - 读到的值。
 * @returns 列表。
 */
function unusedOf(value: unknown): readonly UnusedDep[] {
  if (!Array.isArray(value)) return [];
  const out: UnusedDep[] = [];
  for (const item of value) {
    const name = stringOf(item, "name");
    const section = stringOf(item, "section");
    if (name === undefined) continue;
    if (
      section !== "dependencies" &&
      section !== "devDependencies" &&
      section !== "peerDependencies"
    ) {
      continue;
    }
    out.push({ name, section });
  }
  return out;
}

const input = await readStdinOf(process.stdin);
const reportsAll: PackageReport[] = input
  .split("\n")
  .filter((line) => line.trim().startsWith("{"))
  .map(packageReportOf);
const reports = reportsAll.filter((report) => report.skipped !== true);

// **空输入不能算通过**：pnpm 的 task graph 在 workspace 有循环依赖时会直接拒跑，汇总器读到空输入仍会打印
// 全绿（判据假绿）。走 pnpm 递归之后这一层是最后一道兜底——"没有报告"与"全被跳过"都按没跑起来处理。
if (reportsAll.length === 0) {
  console.error("✗ 没有任何包报告：判据没跑起来（检查 pnpm 递归是否被 workspace 循环依赖挡住）");
  process.exit(1);
}
if (reports.length === 0) {
  console.error("✗ 全部包都被跳过（没有一个带 src/ 的包）：判据没跑起来");
  process.exit(1);
}

const write = process.argv.includes("--write");

const faces = reports.flatMap((report) => report.faces.map((line) => `${report.pkg}  ${line}`));

const unused = reports.flatMap((report) =>
  report.unused.map((dep) => `${report.pkg}  ${dep.name}  [${dep.section}]`),
);

if (write) {
  for (const report of reports) {
    if (report.unused.length === 0) continue;
    const file = join(report.dir, "package.json");
    const manifest = jsonRecordOf(await readFile(file, "utf8"), "package.json");
    for (const dep of report.unused) {
      const section = recordOfOrUndefined(manifest[dep.section]);
      if (section !== undefined) delete section[dep.name];
    }
    await writeFile(file, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    console.log(
      `  - ${report.pkg}：删 ${String(report.unused.length)} 条（${report.unused.map((d) => d.name).join(", ")}）`,
    );
  }
}

let failed = 0;
const reportFinding = (
  label: string,
  bad: readonly string[],
  options: { readonly hint?: string; readonly total?: number } = {},
): void => {
  if (bad.length === 0) {
    console.log("✓ " + label);
    return;
  }
  failed += bad.length;
  console.log(
    "✗ " + label + "：" + String(options.total ?? bad.length) + " 处" + (options.hint ?? ""),
  );
  for (const line of bad.slice(0, 40)) console.log("    " + line);
};

const exViolations = reports.flatMap((report) =>
  (report.exViolations ?? []).map((line) => `${report.pkg}  ${line}`),
);
const remoteLiterals = reports.flatMap((report) =>
  (report.remoteLiterals ?? []).map((line) => `${report.pkg}  ${line}`),
);
const publishExportGaps = reports.flatMap((report) =>
  (report.publishExportGaps ?? []).map((line) => `${report.pkg}  ${line}`),
);

// 从 `reportsAll` 取：没有 `src/` 的发布包（`dsh-oxc-node`）也会被跳过源码判据，但它同样要带钩子。
const publishHookProblems = reportsAll.flatMap((entry) =>
  (entry.publishHookProblems ?? []).map((line) => `${entry.pkg}  ${line}`),
);

reportFinding(
  "面边界（按 `rules.ts` 的 `FACE_EDGES` 矩阵：ui/client/compat/endpoint 可到 contract 与 endpoint；" +
    "server 可到包根与 endpoint；包根可到各面；其余组合红——含 `server→ui`、`ui→server`、`ui→包根`、" +
    "`contract→endpoint`）",
  faces,
);
reportFinding("声明未用（依赖清单 vs 源码/scripts/清单其它字段）", unused, {
  hint: write ? "（已删除）" : "（`just audit --write` 一键删）",
});
reportFinding(
  "扩展边界（agent-ex 只许 contract / testing / endpoint，且扩展之间零依赖）",
  exViolations,
);
reportFinding(
  "发布包带 prepublishOnly 且调 devkit build（发布前先构建，避免发出去的是旧产物）",
  publishHookProblems,
);
reportFinding(
  'deps 键不写字面量（`"remote.xxx"` 一律由 `remoteNamespaceKey(组名)` 给出；只盯 `export const` 会漏掉字面量）',
  remoteLiterals,
);
reportFinding(
  "`publishConfig.exports` 覆盖顶层 `exports` 的每个键（整体替换，漏一个就是发布包少一个面）",
  publishExportGaps,
);

// 面入口（判据 A2）、端点面闭包（判据 A）、契约 / 端点面上游值边（判据 B）都是**零容忍**的：
// `package-audit.ts` 会把命中的每一处都打一行 `✗` 再退出 1——汇总器看不到计数，也**不该**有数字基线。
// 这里只留一行说明它们跑过：`·` 是信息行，不冒充 ✓。
console.log(
  "· 面入口与契约面值边（判据 A / A2 / B / D）：零容忍、无豁免表，命中全列（逐包退出码）",
);

const workspace = process.cwd();

// ── catalog 归属判据 ─────────────────────────────────────────────────────────
// `pnpm-workspace.yaml` 的 `catalog` 只该管**外部 registry 的包**（`react` / `oxlint` / `pg` 这些要对齐版本的）。
// workspace 内的包版本由仓库本身决定：写 `workspace:^` / `workspace:~` 会跟随本地那份，写进 catalog 等于给它的
// 版本开了第二个 home——上游同步改版本时 catalog 那行不会变。
// **判据只在真实仓库上跑**：`summarize.ts` 也被判据自己的用例调用（那是在临时目录里造夹具世界，
// 目录里没有 `pnpm-workspace.yaml`）。没有这份文件 = 不是真实仓库的根，跳过而不是报「判据没跑起来」——
// 否则夹具世界里这条判据会把整个汇总器 exit 掉，连带其它判据一行都不输出。
const catalogSource = await readFile(join(workspace, "pnpm-workspace.yaml"), "utf8").catch(() => undefined);
const catalog = catalogSource === undefined ? undefined : catalogOf(catalogSource);
// **workspace 的包名 → 目录**：按 `pnpm-workspace.yaml` 的 `packages` glob 自己扫，不依赖 `reports`。
// `reports` 只覆盖 `devkit audit` 逐包扫描的那批（`packages/*/*` 等），vendor 里的上游包不在里面——
// 而 catalog 里正是上游包：用 `reports` 当数据源，这条判据等于永远绿。
const workspacePackageDirs =
  catalogSource === undefined
    ? new Map<string, string>()
    : await workspacePackageNamesOf(workspace, catalogSource);
const catalogViolations =
  catalog === undefined ? [] : catalogOwnershipViolationsOf(catalog, workspacePackageDirs);
if (catalog !== undefined && Object.keys(catalog).length === 0) {
  console.error("✗ catalog 归属：一段 catalog 都没读到（判据没跑起来，别当通过）");
  process.exit(1);
}
if (catalogViolations.length > 0) {
  failed += 1;
  console.error(
    "✗ catalog 归属（`pnpm-workspace.yaml` 的 catalog 只该放外部 registry 的包）：" +
      String(catalogViolations.length) +
      " 处",
  );
  for (const violation of catalogViolations) {
    console.error(
      "    " +
        violation.name +
        "（workspace 包在 " +
        violation.dir +
        "）：把引用它的 package.json 里 `catalog:` 改成 `workspace:^`（或 `workspace:~`），并删掉 catalog 这一行",
    );
  }
} else if (catalog !== undefined) {
  console.log(
    "✓ catalog 归属（判 " + String(Object.keys(catalog).length) + " 条：不含任何 workspace 内的包）",
  );
}

// ── 上游装配差集 ─────────────────────────────────────────────────────────────
// 上游（`base` / `web-app` 与其余 bundle）装了哪些行，我们装了哪些行，差在哪。
//
// **不是红判据**：差集里的每一项都是待判断的候选（例外表在 `assembly-exceptions.ts`），所以只打 `·` 信息行，
// 不进退出码；红只留给「基准没读出来」这种判据没跑起来的情形。
//
// 基准为什么读 `cordis.patch.yml` 而不是各 bundle 的 `package.json`：bundle 的清单在同步期被删（它们要求的
// 依赖链已被整条摘掉，见 `vendor/steps.ts`），只留 patch 文件——**patch 就是装配行本身**，也正是要对比的东西。

/** 一个上游 bundle 的装配行。 */
interface UpstreamBundle {
  /** `家族/包`（`bundle/base`）。 */
  readonly label: string;
  readonly rows: readonly Omit<UpstreamRow, "bundle">[];
}

/**
 * 读 `vendor/<上游>/packages/<家族>/<包>/cordis.patch.yml`：一个上游 bundle 一份装配行。
 * @param root - 仓库根。
 * @returns 逐 bundle 的行（按 `家族/包` 排序）。
 */
async function upstreamBundlesOf(root: string): Promise<readonly UpstreamBundle[]> {
  const bundles: UpstreamBundle[] = [];
  for (const upstream of await readdir(join(root, "vendor"), { withFileTypes: true }).catch(
    () => [],
  )) {
    if (!upstream.isDirectory()) continue;
    const packagesDir = join(root, "vendor", upstream.name, "packages");
    for (const family of await readdir(packagesDir, { withFileTypes: true }).catch(() => [])) {
      if (!family.isDirectory()) continue;
      const familyDir = join(packagesDir, family.name);
      for (const pkg of await readdir(familyDir, { withFileTypes: true }).catch(() => [])) {
        if (!pkg.isDirectory()) continue;
        const source = await readFile(join(familyDir, pkg.name, "cordis.patch.yml"), "utf8").catch(
          () => undefined,
        );
        if (source === undefined) continue;
        bundles.push({
          label: family.name + "/" + pkg.name,
          rows: pluginRowsOf(source).map((row) => ({ ...row, capability: capabilityOf(row.name) })),
        });
      }
    }
  }
  return bundles.sort((left, right) => left.label.localeCompare(right.label));
}

/** 基准行（拍平，按 bundle 排序后拼起来）。 */
const upstreamBundles = await upstreamBundlesOf(workspace);
const upstreamRows: readonly UpstreamRow[] = upstreamBundles.flatMap((bundle) =>
  bundle.rows.map((row) => ({ ...row, bundle: bundle.label })),
);
const assemblyReport = process.argv.includes("--assembly");

/**
 * 上游包属于哪个 `packages/<家族>`（`dsh-client-ui-slots` → `client`）：报告按它分层。
 *
 * 分层用**上游的包家族**（`core` / `api` / `client` / `tool` / `session` …），不用 bundle 身份：
 * 同一个缺口常同时出现在几个 bundle 里，按家族分组才看得出「缺的是哪一类面」。
 * @param name - 上游包名（`@deepseek-ai/<x>`）。
 * @returns 家族名；索引里没有的包给 `?`（不静默归到某个家族）。
 */
function upstreamFamilyOf(name: string): string {
  const dir = vendorPackages.get(packageNameOf(name));
  return dir === undefined ? "?" : basename(dirname(dir));
}

/**
 * 打印装配差集的完整报告（遗漏候选按上游包家族分组）：`--assembly` 时打在 `·` 行后面。
 * @param app - 应用名。
 * @param gap - 三份差集。
 */
function printAssemblyReport(app: string, gap: ReturnType<typeof assemblyGapOf>): void {
  console.log(
    "  【" +
      app +
      "】遗漏候选（上游有、我们没有；逐条判断是否要装）。例外表：`assembly-exceptions.ts` " +
      String(exceptionSets().bundles.size) +
      " 个 bundle 整包不装 + " +
      String(exceptionSets().rows.size) +
      " 行不装，理由在条目上",
  );
  const families = new Map<string, (typeof gap.missing)[number][]>();
  for (const row of gap.missing) {
    const family = upstreamFamilyOf(row.name);
    const list = families.get(family) ?? [];
    list.push(row);
    families.set(family, list);
  }
  for (const [family, rows] of [...families.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const bundles = [...new Set(rows.flatMap((row) => row.bundles.map(layerOf)))].sort();
    console.log("    [" + family + "] " + String(rows.length) + " 条  ← " + bundles.join(", "));
    for (const row of rows) {
      console.log(
        "      " +
          row.capability +
          "  id=" +
          (row.id === "" ? "（无 id）" : row.id) +
          "  ← " +
          row.bundles.join(", "),
      );
    }
  }
  console.log("  【" + app + "】额外（我们有、上游所有 bundle 都没有：只列出，不判断）");
  for (const row of gap.extra) console.log("      " + row.capability + "  ← " + row.source);
  console.log("  【" + app + "】被 without 掉的（有意的，不是遗漏）");
  for (const row of gap.removed) console.log("      " + row.row + "  ← " + row.pkg);
}

// ── 端点认领差集 ─────────────────────────────────────────────────────────────
// 判据：客户端会调的每个 remote 组，宿主侧必须有认领者，且该认领者所在的行必须在应用的装配清单里。
// 组名级：只抓「整个组没认领」（浏览器 404 的形态）；方法级由各包的闭环判据守。

/** 上游包名 → 包目录（`@deepseek-ai/x/remote` 的组名要从那个包的源码里读）。 */
const vendorPackages = new Map<string, string>();
/**
 * 递归索引 `vendor/` 下的包目录（跳过 node_modules / target / dist 这类产物目录）。
 * @param dir 目录。
 */
async function indexVendor(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (["node_modules", "target", "dist", "lib"].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await indexVendor(path);
      continue;
    }
    if (entry.name !== "package.json") continue;
    const manifest = jsonRecordOf(await readFile(path, "utf8"), "vendor package.json");
    const name = stringOf(manifest, "name");
    if (name !== undefined) vendorPackages.set(name, dir);
  }
}
await indexVendor(join(workspace, "vendor"));

const owners = new Map<string, string[]>();
for (const report of reports) {
  for (const upstream of report.upstreams) {
    const list = owners.get(upstream) ?? [];
    list.push(report.pkg);
    owners.set(upstream, list);
  }
}

/**
 * 这条 `/src/*` 源码子路径是否「上游**没有**出口面」——只有这种才豁免唯一化（能力层那条例外）。
 *
 * 「出口面」按两条判，任一成立就是**有**：
 * 1. 这个文件**本身**是某个 `exports` 条目的目标（`dsh-scope/src/index.ts` 就是 `exports["."]`）；
 * 2. 根出口**转出**了它（`export * from './brand.ts'` / `export { … } from './brand.ts'`）。
 *
 * 都不成立才算「没给出口面」：`dsh-session-query/src/tracing.ts` 只在自己的 `index.ts` 里按命名空间
 * 内部使用（`import * as tracing from './tracing.ts'`）——上游没把它发出去，直连源码是唯一写法。
 *
 * **只看 `export`，不看 `import`**：上游在自己家里 `import` 一个文件，不等于把它发出去了。这条曾经
 * 按「出现 `from './<file>'` 就算转出」判，于是 `tracing.ts` 被自己的 `index.ts` 的内部 import 误判成
 * 「有出口面」——判据的例外项就这么静默失效了（注释对、实现错）。
 *
 * **不认 `"./src/*": "./src/*"` 这种通配条目**：上游每个包都发它（把源码原样发出去），认了就等于
 * 「所有源码子路径都有出口面」，例外项当场失效。判据问的是「这个文件有没有**专门的**出口」。
 * @param specifier 说明符原文（`@deepseek-ai/<pkg>/src/<file>`）。
 * @returns 是不是「无出口面」的源码子路径。
 */
async function isSourceOnlyUpstream(specifier: string): Promise<boolean> {
  const parts = specifier.split("/");
  const dir = vendorPackages.get(parts.slice(0, 2).join("/"));
  const file = parts.slice(3).join("/");
  if (dir === undefined || file === "") return false;
  const manifest = jsonRecordOf(await readFile(join(dir, "package.json"), "utf8"), specifier);
  const exportsMap = recordOfOrUndefined(manifest["exports"]) ?? {};
  // ① 文件本身就是某个条目的目标（`"./src/*"` 的通配目标不算，见上）。
  for (const value of Object.values(exportsMap)) {
    const target = typeof value === "string" ? value : stringOf(value, "default");
    if (target !== undefined && target.replace(/^\.\//u, "") === "src/" + file) return false;
  }
  // ② 根出口转出了它。
  const root = exportsMap["."];
  if (typeof root !== "string") return true;
  const text = await readFile(join(dir, root), "utf8").catch(() => "");
  // **只认转出**：`export * from './x.ts'` / `export { … } from './x.ts'`（含 `export type` 与 `export * as ns`）。
  // 上游在自己文件里 `import … from './x.ts'` 不等于把 x 发出去了。
  const pattern = new RegExp(
    "export\\s+(?:type\\s+)?(?:\\*(?:\\s+as\\s+\\w+)?|\\{[^}]*\\})\\s*from\\s+['\"]\\./" +
      file.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&") +
      "['\"]",
    "u",
  );
  return !pattern.test(text);
}

// 唯一化的计数**按层**（口径与理由见 `rules.ts` 的「上游复用的两条口径」）：
//   ① 框架组（`zephyr`）：**任何上游面**都不进红名单——同一个上游面被本层多个包共用是设计
//      （`packages/zephyr/AGENTS.md` 判据④）。但它仍是 claimants：上层再直连同一个面就红，
//      因为那个面在本仓已经有承载者了（框架层），上层该走它的出口。
//   ② 其他组：`/src/*` 源码子路径只在上游**没给**出口面时豁免（`dsh-session-query/src/tracing.ts`
//      那条：直连是唯一写法）；有了出口面还直连源码，跟上层直连上游公开实现一样要红。
//
// 判红只剔除框架组，printed 的 claimants 仍是全部——报告要能看出「谁在跟谁抢」。
const sourceOnly = new Map<string, boolean>();
for (const key of owners.keys()) {
  if (!isUpstreamSourceSpecifier(key)) continue;
  sourceOnly.set(key, await isSourceOnlyUpstream(key));
}
/** 包 → 组（`packages/<组>/<包>`）：层只有汇总器判得出来（逐包脚本只看得到一个包）。 */
const groupOfPackage = new Map(reports.map((report) => [report.pkg, report.group]));
const conflicts: string[] = [];
for (const [key, list] of owners) {
  const claimants = [...new Set(list)];
  if (claimants.length < 2) continue;
  const source = isUpstreamSourceSpecifier(key);
  // 例外②（能力层）：上游没给出口面 → 直连源码是唯一写法，谁直连都不算占面。
  if (source && sourceOnly.get(key) === true) continue;
  // 例外①（框架层，**任何上游面**都算）：框架组的导入不进红名单，但仍是 claimants。
  // 组是按 `packages/<组>/` 判的（`rules.ts` 的 `FRAMEWORK_GROUPS`），不看包名。
  const counted = claimants.filter((pkg) =>
    source
      ? !isSourceReuseAllowed({
          group: groupOfPackage.get(pkg) ?? "",
          upstreamHasExportFace: true,
        })
      : !isFrameworkGroup(groupOfPackage.get(pkg) ?? ""),
  );
  if (counted.length === 0) continue;
  conflicts.push(key.replace("#", "/") + "  ← " + claimants.join(", "));
}

reportFinding(
  "上游包唯一化（同一上游包的同一个面只该有一个本地 owner；任何导入都算，含 import type；" +
    "非 owner 走它的出口：类型 /contract、值包根、两端共用词汇 /endpoint；" +
    "框架层（zephyr）的导入不进红名单但算占面的人；其他组的 /src/* 只在上游没给出口面时豁免）",
  conflicts,
);

// ── 非承载者不许直连上游：某个面在本仓**已有承载者**，别的包就不许再直接 import 那个面 ──────
//
// 与唯一化的分工（两条都要，谁也不是谁的特例）：
//   - 唯一化按 `pkg#面` 计数：**两个人抢同一个面**才红（谁也没被点名「该走谁的出口」）。
//   - 这条按「面 → 承载者」判：面已经有主了，**第三个包直接 import 它**就红，哪怕没人跟它抢。
//     这正是「我只是路过来看一眼」——唯一化抓不住它，因为那个桶里一直只有它一个人。
//
// 盲区在**写法**：同一个面可以写成 `@deepseek-ai/P/client`（正规出口），也可以写成
// `@deepseek-ai/P/src/client/sessions/service.ts`（源码子路径）。所以源码子路径按 `rules.ts` 的
// `upstreamFaceOfSource` 归到它那个面上再判（`dsh-conversation` 就是这么绕过 `dsh-session` 的）。
//
// 三条豁免，都不是「表」：
//   ① 承载者自己（`dsh-session` 引它承载的那个面是本职）；
//   ② 那个源码子路径上游**没给**出口面（`isSourceOnlyUpstream`：直连是唯一写法）；
//   ③ 框架层（`zephyr`）：直连上游源码就是它的复用方式；上游别的面另有唯一化与层方向两条管它。
// 面的承载者只认**唯一**导入方：同一个面有两个正规导入方时，那是唯一化那条的事（别重复计数）。
/** 面 → 承载者（`pkg#面` 的唯一导入方）；源码子路径不参与承载者判定（它正是被这条抓的写法）。 */
const carrierOfFace = new Map<string, string>();
for (const [key, list] of owners) {
  if (isUpstreamSourceSpecifier(key)) continue;
  const claimants = [...new Set(list)];
  if (claimants.length !== 1) continue;
  const carrier = claimants[0];
  if (carrier !== undefined) carrierOfFace.set(key, carrier);
}
/**
 * 一个源码子路径说明符归到哪个 `pkg#面`（非源码子路径返回 `undefined`：正规写法由唯一化判）。
 * @param specifier 说明符原文。
 */
function sourceFaceKeyOf(specifier: string): string | undefined {
  if (!isUpstreamSourceSpecifier(specifier)) return undefined;
  const parts = specifier.split("/");
  const name = parts.slice(0, 2).join("/");
  const file = parts.slice(3).join("/");
  if (file === "") return undefined;
  return name + "#" + upstreamFaceOfSource(file);
}
/** 已判过的源码子路径（`isSourceOnlyUpstream` 要读文件，别按出现次数重复读）。 */
const faceOfSource = new Map<string, string | undefined>();
const bypasses: string[] = [];
for (const report of reports) {
  if (isFrameworkGroup(report.group)) continue;
  for (const use of report.upstreamImports ?? []) {
    const faceKey = sourceFaceKeyOf(use.spec);
    if (faceKey === undefined) continue;
    const carrier = carrierOfFace.get(faceKey);
    if (carrier === undefined || carrier === report.pkg) continue;
    if (!faceOfSource.has(use.spec)) faceOfSource.set(use.spec, String(await isSourceOnlyUpstream(use.spec)));
    if (faceOfSource.get(use.spec) === "true") continue;
    bypasses.push(
      report.pkg +
        "（" +        report.group +
        "）  " +
        use.at +
        "  ← " +
        use.spec +
        "（" +
        faceKey +
        " 的承载者是 " +
        carrier +
        "）",
    );
  }
}
reportFinding(
  "非承载者不许直连上游（某个面在本仓已有承载者时，别的包不许再直接 import 那个面——" +
    "源码子路径按面归一化，含 import type；唯一化抓的是「抢面」，这条抓的是「绕过去看一眼」）",
  bypasses,
);

// ── 层方向（架构倒置）：框架层不许引上层包 ────────────────────────────────────
//
// 口径见 `rules.ts` 的「上游复用的两条口径」与 `packages/zephyr/AGENTS.md` 红线①：框架层不认识域，
// 上层只能经框架层的出口用它。框架层一引 `@morlay/dsh-*` / `@morlay/agent-*` 这类包，它就成了
// 某一个域的框架，别的域装不进来 —— 比「多装一份上游运行时」严重，因为它改的是依赖方向。
//
// **按层判，不按包名前缀**：被引包属于哪一层，由它在 `packages/<组>/` 下的位置决定（`report.group`）。
// 不在工作区里的 `@morlay/*`（外部包）不知道层，不判 —— 这条只判本仓能确认的倒置。
// 任何导入都算（`import type` 也算）：类型边同样是对上层域的认知耦合。
const inversions = reports.flatMap((report) =>
  isFrameworkGroup(report.group)
    ? (report.morlayImports ?? []).flatMap((use) => {
        const target = packageNameOf(use.spec);
        const targetGroup = groupOfPackage.get(target) ?? "";
        if (!isArchitectureInversion({ fromGroup: report.group, toGroup: targetGroup })) return [];
        return [
          report.pkg +
            "（" +
            report.group +
            "）  " +
            use.at +
            "  ← " +
            target +
            "（" +
            targetGroup +
            "）",
        ];
      })
    : [],
);
reportFinding(
  "层方向（框架层不引上层包：`@morlay/` 后接能力层 / 扩展层 / bundle 层的包一律不许，含 import type）",
  inversions,
);

/** 已解析过的上游说明符 → 组名（口径见下面的 `resolveUpstreamGroups`）。 */
const upstreamGroups = new Map<string, readonly string[]>();
/** `/namespace: '…'/` 的取值（上游 typert 产物与源码里都是这个写法）。 */
const NAMESPACE_PATTERN = /namespace:\s*['"]([\w.$-]+)['"]/gu;
/**
 * 一个文件里声明的 namespace 集合。
 * @param file 文件路径。
 * @returns 组名集合（读不到文件时为空）。
 */
async function namespacesIn(file: string): Promise<Set<string>> {
  const found = new Set<string>();
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return found;
  for (const match of text.matchAll(NAMESPACE_PATTERN)) {
    if (match[1] !== undefined) found.add(match[1]);
  }
  return found;
}
/**
 * 解析一个上游 remote 出口说明符声明的组名。
 *
 * **口径：读那个包的 typert 产物**（包里 `exports["./remote"]` / `exports["./typert"]` 指向的文件）——
 * 那正是「这个包的这一面声明的 namespace」。之前是**整包扫 `namespace:`**，于是宿主半的服务 namespace
 * （`sessionStatus`、`sessionReferenceResolver`）与协议频道都被算成「浏览器会调的组」，差集里的假阳性
 * 全来自那里；豁免表就是这么长出来的。老上游没有 typert 产物时才退回 `src` 扫描。
 * @param specifier 说明符（`@deepseek-ai/<pkg>` 或它的子路径）。
 * @returns 组名列表；解析不出来时为空（汇总器会把它当「未知」报出来，不当通过）。
 */
async function resolveUpstreamGroups(specifier: string): Promise<readonly string[]> {
  const cached = upstreamGroups.get(specifier);
  if (cached !== undefined) return cached;
  const parts = specifier.split("/");
  const packageName = parts.slice(0, 2).join("/");
  const subpath = parts.slice(2).join("/");
  const dir = vendorPackages.get(packageName);
  const found = new Set<string>();
  if (dir !== undefined) {
    const manifest = jsonRecordOf(
      await readFile(join(dir, "package.json"), "utf8"),
      packageName + " package.json",
    );
    const exportsMap = recordOfOrUndefined(manifest["exports"]) ?? {};
    // 说明符指到哪个出口就读哪个；指向包根时，`./remote` 与 `./typert` 是两面（客户端半 / 宿主半）。
    const entries = subpath === "" ? ["./remote", "./typert"] : ["./" + subpath];
    let artifacts = 0;
    for (const entry of entries) {
      const target = typeof exportsMap[entry] === "string" ? exportsMap[entry] : undefined;
      if (target === undefined) continue;
      for (const name of await namespacesIn(join(dir, target))) found.add(name);
      artifacts += 1;
    }
    if (artifacts === 0) {
      const walkSrc = async (target: string): Promise<void> => {
        for (const entry of await readdir(target, { withFileTypes: true }).catch(() => [])) {
          const path = join(target, entry.name);
          if (entry.isDirectory()) {
            if (entry.name !== "node_modules") await walkSrc(path);
            continue;
          }
          if (!/\.(ts|tsx|mts)$/u.test(entry.name)) continue;
          for (const name of await namespacesIn(path)) found.add(name);
        }
      };
      await walkSrc(join(dir, "src"));
    }
  }
  const groups = [...found].sort();
  upstreamGroups.set(specifier, groups);
  return groups;
}

/**
 * 全仓追链索引：出口映射 + 转出事实（`remote-claims.ts` 的 `buildUpstreamIndex`）。
 *
 * 认领实参常是**本地常量或类**，要经一到几跳转出（`dsh-conversation` → `@morlay/dsh-session/endpoint` →
 * `@deepseek-ai/dsh-api-session-controller/remote`）才落到上游产物。逐包脚本只看得见自己那一跳，
 * 所以索引在汇总器这一层建（它看得见全部包）。
 */
const upstreamIndex = buildUpstreamIndex({
  entries: reports.flatMap((entry) => entry.exportEntries ?? []),
  reexports: reports.flatMap((entry) => entry.reexports ?? []),
});

/** 认领行的组名解析不出来（合并类表也没找到）：**不能当通过**。 */
const remoteClaimUnresolved: string[] = [];
const classTable = new Map<string, { group: string; base: string; own: boolean }>();
for (const fact of reports.flatMap((entry) => entry.remoteClasses ?? [])) {
  classTable.set(fact.name, { group: fact.group, base: fact.base, own: fact.own });
}
/**
 * 沿合并后的类表解析组名（`@RemoteGroup()` 无名的那批行靠它）。
 * @param row 行身份（`class:<类名>`）。
 * @returns 组名；解析不出来为空串。
 */
function resolveGroupOfRow(row: string): string {
  let current = classTable.get(row.slice("class:".length));
  for (let hop = 0; hop < 8 && current !== undefined; hop += 1) {
    if (current.group !== "") return current.group;
    current = current.base === "" ? undefined : classTable.get(current.base);
  }
  return "";
}
/**
 * 挂载认领只拿到本地名的那些：用全仓转出表追到上游说明符后补成 `mount` 认领。
 *
 * 追不到的不静默丢：进 `remoteClaimUnresolved`（「不能当通过」）。
 * @returns 补出来的认领。
 */
function pendingMountClaims(): readonly RemoteClaim[] {
  const claims: RemoteClaim[] = [];
  for (const entry of reports) {
    for (const pending of entry.remotePendingMounts ?? []) {
      const spec = resolveUpstreamSpecifier(
        {
          pkg: entry.pkg,
          file: pending.file,
          local: pending.local,
          specifier: pending.specifier,
        },
        upstreamIndex,
      );
      // 追不到就是**没有认领**，不是解析错：`fromCordis(契约, 上游类)` 的契约那一支是本仓自己的类，
      // 追不到是常态、本来也不产生认领。真正的缺口由差集本身报，这里不制造噪声。
      if (spec === undefined) continue;
      claims.push({ kind: "mount", group: "spec:" + spec, row: pending.row, file: pending.file });
    }
  }
  return claims;
}

const allClaims = [
  ...reports
    .flatMap((entry) => entry.remoteClaims ?? [])
    .map((claim) =>
      claim.kind === "handler" && claim.group === ""
        ? { ...claim, group: resolveGroupOfRow(claim.row) }
        : claim,
    )
    .filter((claim) => {
      if (claim.kind !== "handler" || claim.group !== "") return true;
      remoteClaimUnresolved.push(claim.row + "  " + claim.file);
      return false;
    }),
  ...pendingMountClaims(),
];
/**
 * 由入口服务统一注册的那些宿主行（跨包）。
 *
 * 只收**能解析出组名**的类：契约类也在类表里，但它不进任何 provide 清单，`installedRows` 里没有它，
 * 于是不会伪造认领。真正决定「算不算装上」的仍是它那一行在不在清单里。
 * @returns 认领事实。
 */
function entryServiceClaims(): readonly RemoteClaim[] {
  const claims: RemoteClaim[] = [];
  for (const [name, meta] of classTable) {
    // 只对**自己标了 `@RemoteGroup`** 的类发（宿主行）：契约类没有装饰器（`remoteGroupOwn` 为空），
    // 纯适配行（`extends fromCordis`）也没有——它们的执行面归上游 SRC，入口服务不注册。
    if (!meta.own) continue;
    const group = resolveGroupOfRow("class:" + name);
    if (group === "") continue;
    claims.push({ kind: "entryService", group, row: "class:" + name, file: "" });
  }
  return claims;
}

const allDemands = reports.flatMap((entry) => entry.remoteDemands ?? []);
const allEdges = reports.flatMap((entry) => entry.remoteEdges ?? []);
const allLists = reports.flatMap((entry) => entry.remoteLists ?? []);
const allRemovals = reports.flatMap((entry) => entry.remoteRemovals ?? []);
const remoteUnknowns = reports.flatMap((entry) =>
  (entry.remoteUnknown ?? []).map((line) => entry.pkg + "  " + line),
);

// 基准一行都没读到 = 判据没跑起来（vendor 的 patch 文件被删了 / 上游改了文件名）：**不能当通过**。
// 没有 vendor 树（夹具根、只跑汇总器的单元场景）不算：那里本来就没有上游可比，说一句就够。
const hasVendor = await stat(join(workspace, "vendor"))
  .then((info) => info.isDirectory())
  .catch(() => false);
if (upstreamRows.length === 0) {
  if (hasVendor) {
    console.error(
      "✗ 上游装配差集：一个上游 bundle 的 cordis.patch.yml 都没读到（判据没跑起来，别当通过）",
    );
    failed += 1;
  } else {
    console.log("· 上游装配差集：没有 vendor 树，跳过（这条信息只在 vendor 存在时有意义）");
  }
}

if (allClaims.length > 0 && allDemands.length > 0) {
  const demandGroups = new Set(allDemands.map((demand) => demand.group));
  const claimGroups = new Set(
    allClaims.map((claim) => claim.group).filter((group) => group !== ""),
  );
  console.log(
    "· 端点认领差集原料：需求 " +
      String(demandGroups.size) +
      " 组，认领 " +
      String(claimGroups.size) +
      " 组，provide 清单 " +
      String(allLists.length) +
      " 份",
  );
}

if (allClaims.length === 0 && allDemands.length === 0) {
  console.error("✗ 端点认领差集：一个组都没解析出来（判据没跑起来，别当通过）");
  failed += 1;
} else {
  // 先把两类 `spec:` 都解析成组名，再算差集（`missingClaimsOf` 是同步的）。
  const specifiers = new Set<string>();
  for (const claim of allClaims) {
    // `descriptor` 的说明符在 `row` 上，`mount`（挂载上游类）的在 `group` 上。
    if (claim.row.startsWith("spec:")) specifiers.add(claim.row.slice(5));
    if (claim.group.startsWith("spec:")) specifiers.add(claim.group.slice(5));
  }
  for (const demand of allDemands)
    if (demand.group.startsWith("spec:")) specifiers.add(demand.group.slice(5));
  for (const specifier of specifiers) await resolveUpstreamGroups(specifier);
  const groupsOf = (specifier: string): readonly string[] => upstreamGroups.get(specifier) ?? [];

  const appNames = (await readdir(join(workspace, "apps"), { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const app of appNames) {
    const file = join(workspace, "apps", app, "src", "zephyr.provide.ts");
    const source = await readFile(file, "utf8").catch(() => undefined);
    if (source === undefined) {
      // 不是静默跳过：没有清单的应用也要出现在报告里，否则「新应用漏判据」没人知道。
      console.log(
        "· 端点认领差集（应用 " + app + "）：跳过（无清单 apps/" + app + "/src/zephyr.provide.ts）",
      );
      continue;
    }
    const assembly = await assemblyFactsOf(source);
    const installed = installedOf({
      calls: assembly.calls,
      edges: [...allEdges, ...assembly.edges],
      lists: allLists,
      removals: allRemovals,
      withouts: assembly.withouts,
    });
    // **入口服务的认领只在它真装上时才算**：清单闭包里没有 `provideRemoteGroups()` 时，各宿主行
    // 自己又不再自注册 ⇒ 那些组必须重新变成「没有认领者」。这是这条判据有牙的地方。
    const entryInstalled =
      installed.provides.has(ENTRY_SERVICE_PROVIDE) || installed.rows.has(ENTRY_SERVICE_ROW);
    const claims = entryInstalled ? [...allClaims, ...entryServiceClaims()] : allClaims;
    const { missing, unknown } = missingClaimsOf({
      demands: allDemands,
      claims,
      installedRows: installed.rows,
      upstreamGroupsOf: groupsOf,
    });
    const lines = missing.map((item) => {
      const why = item.claimedSomewhere
        ? "有行但没装上（被 without 剔了 / 清单没装）"
        : "没有认领者";
      const demandsText = [...new Set(item.demands)].slice(0, 3).join(", ");
      return item.group + "  " + why + "  需求方：" + demandsText;
    });
    const label =
      "端点认领差集（应用 " + app + "：每个浏览器会调的组，宿主侧都要有装上清单的认领者）";
    // **只有一档**：没有「report 档」这种把红变绿的口子，差集里的每一项都计入失败。
    reportFinding(label, lines);
    for (const line of unknown) console.log("    ⚠ " + line);

    // 上游装配差集：同一份装配清单，对着上游每个 bundle 的行看一遍。
    const ourFacts = await ourAssemblyOf(source);
    const rows = new Map<string, OurRow>();
    for (const row of ourFacts.rows) rows.set(row.capability, row);
    // 本装配闭包里装上的包，加上它的**值边**：一个包绑着的上游包，等于我们有行在绑那个上游能力
    // （本仓的扩展包就是这么覆盖上游能力的：`@morlay/dsh-session` 绑 `dsh-session-persistence` 那一行）。
    for (const entry of reports) {
      const installedPackage = (entry.remoteLists ?? []).some((list) =>
        installed.provides.has(list.provide),
      );
      if (!installedPackage) continue;
      for (const spec of entry.upstreamValues ?? []) {
        const capability = capabilityOf(spec);
        rows.set(capability, { capability, source: entry.pkg + "（值边）" });
      }
    }
    // dsh profile 里的行：我们自己发的 bundle（`packages/dsh-bundle/*`）本身就是一行。
    for (const entry of reportsAll) {
      if (entry.group !== "dsh-bundle") continue;
      const capability = capabilityOf(entry.pkg);
      rows.set(capability, { capability, source: "bundle:" + entry.pkg });
    }
    const exceptions = exceptionSets();
    const gap = assemblyGapOf({
      upstream: upstreamRows,
      ours: { ...ourFacts, rows: [...rows.values()] },
      exceptedBundles: exceptions.bundles,
      exceptedRows: exceptions.rows,
    });
    console.log(
      "· 上游装配差集（应用 " +
        app +
        "）：基准 " +
        String(upstreamBundles.length) +
        " 个 bundle / " +
        String(upstreamRows.length) +
        " 行；遗漏候选 " +
        String(gap.missing.length) +
        "、额外 " +
        String(gap.extra.length) +
        "、被 without 掉的 " +
        String(gap.removed.length) +
        "（明细：`devkit audit --assembly`）",
    );
    if (assemblyReport) printAssemblyReport(app, gap);
  }
}

// 解析不出来的东西单独打印：**不能当通过**，但也不静默——它要变成补解析或一条写明理由的豁免。
if (remoteUnknowns.length > 0) {
  console.log(
    "· 端点认领差集：解析不出 " + String(remoteUnknowns.length) + " 处（补解析或写豁免理由）",
  );
  for (const line of remoteUnknowns.slice(0, 20)) console.log("    " + line);
}
if (remoteClaimUnresolved.length > 0) {
  console.log(
    "· 端点认领差集：认领行的组名解析不出 " +
      String(remoteClaimUnresolved.length) +
      " 处（补解析）",
  );
  for (const line of remoteClaimUnresolved.slice(0, 20)) console.log("    " + line);
}

/**
 * workspace 内的包名 → 相对仓库根的目录。
 *
 * 按 `pnpm-workspace.yaml` 的 `packages` glob 展开（`vendor/…/packages/星/星` 这类），逐目录读 `package.json`。
 * **不用 `pnpm -r list`**：这条判据要在同一进程里跑完，起一个 pnpm 子进程既慢又让 `audit` 的输出时序变乱。
 * @param root - 仓库根。
 * @param workspaceSource - `pnpm-workspace.yaml` 的全文。
 * @returns 包名 → 相对仓库根的目录。
 */
async function workspacePackageNamesOf(
  root: string,
  workspaceSource: string,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const pattern of workspacePackagePatternsOf(workspaceSource)) {
    // glob 到目录：`a/*/*` 展开成两级，`a/*` 一级。段数决定递归深度。
    const segments = pattern.split("/").filter((segment) => segment !== "");
    const candidates = await expandPattern(root, segments);
    for (const dir of candidates) {
      const manifest = await readFile(join(root, dir, "package.json"), "utf8").catch(() => undefined);
      if (manifest === undefined) continue;
      const name = stringOf(jsonRecordOf(manifest, "package.json"), "name");
      if (name !== undefined) found.set(name, dir);
    }
  }
  return found;
}

/**
 * `pnpm-workspace.yaml` 的 `packages` 段里的 glob（去掉注释与引号）。
 * @param source - 文件全文。
 * @returns glob 列表。
 */
function workspacePackagePatternsOf(source: string): string[] {
  const patterns: string[] = [];
  let inside = false;
  for (const line of source.split("\n")) {
    const topLevel = /^([A-Za-z][\w-]*):\s*$/u.exec(line);
    if (topLevel !== null) {
      inside = topLevel[1] === "packages";
      continue;
    }
    if (!inside) continue;
    const entry = /^\s+-\s*["']?([^"'#]+?)["']?\s*$/u.exec(line);
    if (entry === null) continue;
    const pattern = entry[1];
    if (pattern !== undefined && pattern !== "") patterns.push(pattern);
  }
  return patterns;
}

/**
 * 把一个不含 `**` 的 glob 展开成目录清单（只认 `*`，段数决定层数）。
 * @param root - 仓库根。
 * @param segments - glob 的各段。
 * @returns 相对仓库根的目录。
 */
async function expandPattern(root: string, segments: readonly string[]): Promise<string[]> {
  let current: string[] = [""];
  for (const segment of segments) {
    const next: string[] = [];
    for (const base of current) {
      const dir = base === "" ? root : join(root, base);
      if (segment !== "*") {
        next.push(base === "" ? segment : base + "/" + segment);
        continue;
      }
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        next.push(base === "" ? entry.name : base + "/" + entry.name);
      }
    }
    current = next;
  }
  return current.filter((dir) => dir !== "");
}

process.exit(failed === 0 || write ? 0 : 1);