// 文档引用的三条判据：死链 / label 重写文件名 / 裸路径。
//
// **为什么是工具而不是一段规范**：这三条都能机械判定。写在 `.agents/standards/record-format.md`
// 就只能靠人记；根 `AGENTS.md` 的红线是「能机械检查的规则必须做成工具」。
// 入口是 `just audit` 的**根汇总**那一步（`docs-scan.ts`）——文档跨包，逐包扫描看不到别的包的 md。
//
// 三条判据（每条的正面与反面都有用例，见 `__tests__/docs-links.spec.ts`）：
//   ① dead-link          `[label](相对路径)` 的目标不存在 —— error
//                        （`http(s)://` / `mailto:` / `#锚点` 跳过）
//   ② label-rewrite      label 去掉反引号后等于目标的 basename / 目录名 —— error（文档与目录目标）
//   ② label-rewrite-file 同一条命中落在**代码/配置文件**上 —— warn：只计数，下一轮定判据或豁免
//   ③ bare-path          正文里裸着仓库内路径却没做成链接 —— error（存量 0，见下面的实测记录）
//
// **为什么 ② 分两档**：文档的 label 要说清「点进去能得到什么」（`[怎么验证](./how-to-verify.md)`），
// 而 `[`rules.ts`](../../devpackages/devkit/src/audit/rules.ts)` 这类代码链接的 label 就是它指的那个文件
// ——「就是这个文件」本身就是它能给的信息。全仓实测：文档/目录目标 62 处（本轮清零），代码/配置目标
// 61 处（跨 40 份 adrs / standards 的记录正文，改它们要动别人域的措辞）。所以代码那半本轮只计数，
// 不悄悄关掉：`just audit` 每次都会打出这个数。
//
// **不做的事**（边界写清，免得下一轮顺手加一条没用例的死代码）：图片 `![](…)`、引用式链接 `[a][b]`、
// HTML `<a href>` —— 记录树里一处都没有；真出现了再加（先量后立）。
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

/** 判据名。 */
export type DocRule = "dead-link" | "label-rewrite" | "label-rewrite-file" | "bare-path";

/** 判据的档位：`error` 计入退出码，`warn` 只计数。 */
export type DocMode = "error" | "warn";

/** 每条判据的档位与一句话判据（报告标题用，顺序就是报告顺序）。 */
export const DOC_RULES: Readonly<Record<DocRule, { mode: DocMode; summary: string }>> = {
  "dead-link": { mode: "error", summary: "死链（`[label](相对路径)` 的目标必须存在）" },
  "label-rewrite": {
    mode: "error",
    summary: "label 重写文件名（文档与目录链接：说清点进去能得到什么）",
  },
  "label-rewrite-file": {
    mode: "warn",
    summary: "同一命中落在代码 / 配置文件上（本轮只计数，下一轮定判据或豁免）",
  },
  "bare-path": { mode: "error", summary: "裸路径（正文里的仓库内路径要做成链接）" },
};

/** 一条违规：位置 + 那一行原文 + 为什么不行（报告要能直接定位，不许只说「第 12 行有问题」）。 */
export interface DocViolation {
  readonly rule: DocRule;
  /** 相对仓库根的路径（`/` 分隔）。 */
  readonly file: string;
  /** 1-based 行号。 */
  readonly line: number;
  /** 那一行原文（去首尾空白）：报告里原样给出，能直接搜到。 */
  readonly text: string;
  /** 为什么不行：解析结果 + 怎么改。 */
  readonly why: string;
}

// ── 行内结构：代码跨度与链接

/** 行内跨度 `[start, end)`。 */
type Span = readonly [number, number];

/** 行内代码（反引号成对、等长）：`x` 与 ``x`` 都认，混着用的不认（记录树里没有）。 */
const CODE_SPAN = /(`+)([^`]*?)\1/gu;

/** 行内链接：`[label](target)` 与 `[label](<target>)`。标题（`path "title"`）不支持——记录树里没有。 */
const LINK = /!?\[([^[\]]*)\]\(\s*(?:<([^>]*)>|([^()\s]+))\s*\)/gu;

/** 代码围栏（``` 或 ~~~，允许缩进——列表里的围栏常缩进两个空格）。 */
const FENCE = /^\s*(`{3,}|~{3,})/u;

/** 标题行（`#` 打头）：标题是这份文档自己的名字，不是正文里的引用。 */
const HEADING = /^\s*#{1,6}\s/u;

/** 解析出来的一条行内链接。 */
interface ParsedLink {
  readonly label: string;
  readonly target: string;
  /** 整条链接在行内的跨度（裸路径判定要把它抹成空白，免得同一个路径又被算一次）。 */
  readonly span: Span;
}

/** 一行里解析出来的跨度事实。 */
interface LineFacts {
  readonly code: readonly Span[];
  readonly links: readonly ParsedLink[];
}

/**
 * 一个下标是不是落在某个跨度里。
 * @param spans 跨度列表。
 * @param index 下标。
 */
function isInside(spans: readonly Span[], index: number): boolean {
  return spans.some(([start, end]) => index >= start && index < end);
}

/**
 * 一行里的全部跨度事实。
 * @param raw 一行原文。
 * @returns 行内代码跨度与链接。
 */
function lineFacts(raw: string): LineFacts {
  const code: Span[] = [];
  for (const match of raw.matchAll(CODE_SPAN)) {
    const start = match.index;
    code.push([start, start + match[0].length]);
  }
  const links: ParsedLink[] = [];
  for (const match of raw.matchAll(LINK)) {
    const start = match.index;
    // 图片不在判据里；行内代码里的「链接」不是链接（`` `[x](./y)` `` 是在讲写法）。
    if (match[0].startsWith("!")) continue;
    if (isInside(code, start)) continue;
    links.push({
      label: match[1] ?? "",
      target: match[2] ?? match[3] ?? "",
      span: [start, start + match[0].length],
    });
  }
  return { code, links };
}

/**
 * 逐行给出**代码块之外**的行：围栏那一行本身与围栏里的行都不算正文。
 * @param text 整份文档。
 * @returns 行号（1-based）与原文。
 */
export function proseOf(text: string): readonly { line: number; raw: string }[] {
  const out: { line: number; raw: string }[] = [];
  let fence: string | undefined;
  for (const [index, raw] of text.split(/\r?\n/u).entries()) {
    const opened = FENCE.exec(raw);
    if (opened !== null) {
      const marker = (opened[1] ?? "").slice(0, 1);
      if (fence === undefined) fence = marker;
      else if (fence === marker) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    out.push({ line: index + 1, raw });
  }
  return out;
}

/**
 * 正文里的全部链接（代码块里的不算）。
 * @param text 整份文档。
 * @returns 链接（带行号与那一行原文）。
 */
export function linksOf(text: string): readonly (ParsedLink & { line: number; text: string })[] {
  const out: (ParsedLink & { line: number; text: string })[] = [];
  for (const { line, raw } of proseOf(text)) {
    for (const link of lineFacts(raw).links) out.push({ ...link, line, text: raw.trim() });
  }
  return out;
}

// ── 判据 ① 死链

/**
 * 目标的路径部分（去掉 `#锚点` 与 `?查询`）。
 * @param target 链接目标原文。
 */
export function targetPathOf(target: string): string {
  const hash = target.indexOf("#");
  const noAnchor = hash < 0 ? target : target.slice(0, hash);
  const query = noAnchor.indexOf("?");
  return (query < 0 ? noAnchor : noAnchor.slice(0, query)).trim();
}

/**
 * 这个目标要不要按仓库内路径检查。
 *
 * 跳过三类：空 / 纯锚点（`#x`）、协议相对（`//host`）、带 scheme 的（`http:` / `mailto:` / `file:` …）。
 * 其余一律按「相对当前文件」解析。
 * @param target 链接目标原文。
 */
export function isCheckableTarget(target: string): boolean {
  const path = targetPathOf(target);
  if (path === "") return false;
  if (path.startsWith("//")) return false;
  return !/^[a-z][a-z0-9+.-]*:/iu.test(path);
}

// ── 判据 ② label 重写文件名

/**
 * label 是不是在重写目标的名字。
 *
 * 三种命中（都是「把文件名当成了描述」）：等于 basename（`how-to-verify.md`）、等于去掉扩展名的
 * basename（`how-to-verify`）、等于目录名（`adrs`）。**说清「点进去得到什么」的 label 不会被命中**：
 * `[怎么验证](./how-to-verify.md)` / `[仓库根规则](../AGENTS.md)` / `[决策记录](../adrs)`。
 *
 * label 里的反引号先去掉（`` [`AGENTS.md`](../AGENTS.md) `` 与 `[AGENTS.md](../AGENTS.md)` 是同一件事）。
 * 这条只管「命中了没有」；命中之后落在文档/目录上还是代码文件上，由调用方分档（见 `DOC_RULES`）。
 * @param label 链接 label 原文。
 * @param target 链接目标原文。
 * @returns 命中的那个名字；没命中返回 `undefined`。
 */
export function rewrittenName(label: string, target: string): string | undefined {
  const clean = label.replace(/`/gu, "").trim();
  if (clean === "") return undefined;
  const path = targetPathOf(target).replace(/\/+$/u, "");
  if (path === "") return undefined;
  const base = path.slice(path.lastIndexOf("/") + 1);
  if (base === "") return undefined;
  if (clean === base) return base;
  const dot = base.lastIndexOf(".");
  if (dot > 0 && clean === base.slice(0, dot)) return base.slice(0, dot);
  return undefined;
}

// ── 判据 ③ 裸路径

// 三类「看着就是仓库里的文件」的写法：仓根目录打头的相对路径、`src/` 打头的（包内路径），
// 以及裸着的 `*.md` 文件名。前面那个后行断言是为了不把 `xpackages/…` 的尾巴当命中。
const BARE_PATTERNS: readonly RegExp[] = [
  /(?<![\w./@-])(?:packages|devpackages|apps|tool|vendor|\.agents)\/[\w./@%-]+/gu,
  /(?<![\w./@-])src\/[\w./@%-]+/gu,
  /(?<![\w./@-])[\w-]+\.md(?![\w-])/gu,
];

/**
 * 一行里裸着的仓库内路径：先把链接与行内代码抹成空白，再按 `BARE_PATTERNS` 找。
 *
 * 标题行不算正文（`# AGENTS.md` / `# packages/agent-ex` 是文档自己的名字，不是「忘了做链接」）。
 * @param raw 一行原文。
 * @param facts 这一行的跨度事实。
 * @returns 裸路径原文（去重、保序）。
 */
function barePathsOfLine(raw: string, facts: LineFacts): string[] {
  if (HEADING.test(raw)) return [];
  const chars = raw.split("");
  for (const [start, end] of [...facts.code, ...facts.links.map((link) => link.span)]) {
    chars.fill(" ", start, end);
  }
  const bare = chars.join("");
  const found: string[] = [];
  for (const pattern of BARE_PATTERNS) {
    for (const match of bare.matchAll(pattern)) {
      const hit = match[0].replace(/[.,;:]+$/u, "");
      if (!found.includes(hit)) found.push(hit);
    }
  }
  return found;
}

// ── 一份文档

/** 一个路径在盘上是什么。 */
export type PathKind = "file" | "dir" | "missing";

/** 查一个绝对路径的种类。 */
export type KindOf = (path: string) => Promise<PathKind>;

/** 一份文档的判据输入。 */
export interface DocInput {
  /** 相对仓库根的路径（`/` 分隔）。 */
  readonly file: string;
  readonly text: string;
  /** 仓库根的绝对路径。 */
  readonly root: string;
  /** 路径种类（真实 fs 即可：用例造临时目录，不造假 fs）。 */
  readonly kindOf: KindOf;
}

/**
 * 一份文档所在目录（相对仓库根）。
 * @param file 相对路径。
 */
function dirOf(file: string): string {
  const cut = file.lastIndexOf("/");
  return cut < 0 ? "" : file.slice(0, cut);
}

/**
 * 相对目标 → 绝对路径（`/` 打头按仓库根算）。
 * @param root 仓库根。
 * @param here 文档所在目录（相对仓库根）。
 * @param path 目标路径（已去掉锚点）。
 */
function resolveTarget(root: string, here: string, path: string): string {
  return path.startsWith("/") ? join(root, path) : resolve(join(root, here), path);
}

/**
 * 命中「label 重写文件名」之后落在哪一档：文档与目录是 error，代码 / 配置文件是 warn。
 * @param kind 目标在盘上是什么。
 * @param path 目标路径（已去掉锚点）。
 */
function labelRuleOf(kind: PathKind, path: string): DocRule {
  if (kind === "dir" || path.endsWith(".md")) return "label-rewrite";
  return "label-rewrite-file";
}

/**
 * 判一份文档。
 * @param input 文档与解析所需的根。
 * @returns 违规列表（空 = 绿）。
 */
export async function checkDoc(input: DocInput): Promise<DocViolation[]> {
  const { file, text, root, kindOf } = input;
  const here = dirOf(file);
  const out: DocViolation[] = [];
  for (const { line, raw } of proseOf(text)) {
    const facts = lineFacts(raw);
    const trimmed = raw.trim();
    for (const link of facts.links) {
      if (!isCheckableTarget(link.target)) continue;
      const path = targetPathOf(link.target);
      const absolute = resolveTarget(root, here, path);
      const kind = await kindOf(absolute);
      if (kind === "missing") {
        const resolved = relative(root, absolute).split("\\").join("/");
        out.push({
          rule: "dead-link",
          file,
          line,
          text: trimmed,
          why: "目标不存在：`" + path + "` 解析为 `" + resolved + "`",
        });
        continue;
      }
      const rewritten = rewrittenName(link.label, link.target);
      if (rewritten === undefined) continue;
      out.push({
        rule: labelRuleOf(kind, path),
        file,
        line,
        text: trimmed,
        why:
          "label `" +
          rewritten +
          "` 就是目标的名字：label 要说清「点进去能得到什么」" +
          "（例：`[怎么验证](./how-to-verify.md)`、`[仓库根规则](../AGENTS.md)`）",
      });
    }
    for (const bare of barePathsOfLine(raw, facts)) {
      out.push({
        rule: "bare-path",
        file,
        line,
        text: trimmed,
        why: "正文里裸着 `" + bare + "`：做成链接，label 说清点进去能得到什么",
      });
    }
  }
  return out;
}

// ── 全仓扫描

// 不进判据的目录：产物（`node_modules` / `vendor` / `target` / `dist`）与临时目录
// （`.tmp` 是测试产物、`.scratch` 是人工票据——两处都不进仓库）。
const SKIP_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  "vendor",
  "target",
  "dist",
  ".git",
  ".tmp",
  ".scratch",
]);

/**
 * 这份 md 在不在判据范围内：`.agents/**` 与每份 `AGENTS.md` / `README.md`。
 * @param path 相对路径（`/` 分隔）。
 */
export function isScannedDoc(path: string): boolean {
  if (!path.endsWith(".md")) return false;
  const parts = path.split("/");
  if (parts.some((part) => SKIP_DIRS.has(part))) return false;
  const base = parts[parts.length - 1] ?? "";
  return base === "AGENTS.md" || base === "README.md" || parts.includes(".agents");
}

/**
 * 递归列出要判的 md（相对 root、`/` 分隔、排好序）。
 * @param root 仓库根。
 */
export async function docFilesOf(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const next = prefix === "" ? entry.name : prefix + "/" + entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(join(dir, entry.name), next);
      } else if (isScannedDoc(next)) out.push(next);
    }
  };
  await walk(root, "");
  return out.sort();
}

/** 全仓文档判据的结果。 */
export interface DocScan {
  /** 判了多少份 md（报告里要说出来：扫空 = 绿是假绿）。 */
  readonly files: number;
  readonly violations: readonly DocViolation[];
}

/**
 * 真实 fs 上的路径种类。
 * @param path 绝对路径。
 */
async function realKindOf(path: string): Promise<PathKind> {
  return await stat(path).then(
    (info) => (info.isDirectory() ? "dir" : "file"),
    () => "missing",
  );
}

/**
 * 扫一个仓库。
 * @param root 仓库根的绝对路径。
 * @returns 份数与违规。
 */
export async function scanDocs(root: string): Promise<DocScan> {
  const files = await docFilesOf(root);
  const violations: DocViolation[] = [];
  for (const file of files) {
    const text = await readFile(join(root, file), "utf8");
    violations.push(...(await checkDoc({ file, text, root, kindOf: realKindOf })));
  }
  return { files: files.length, violations };
}

/**
 * 一条违规的报告文本：`文件:行  判据` + 那一行原文 + 为什么不行。
 * @param violation 违规。
 */
export function formatViolation(violation: DocViolation): string {
  return [
    violation.file + ":" + String(violation.line) + "  " + violation.rule,
    "    原文 | " + violation.text,
    "    问题 | " + violation.why,
  ].join("\n");
}
