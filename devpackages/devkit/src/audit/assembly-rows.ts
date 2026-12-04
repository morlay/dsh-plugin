// **上游装配差集**的纯逻辑：上游每个 bundle 的装配行 → 能力集合；我们的装配 → 能力集合；三份差集。
//
// 判据一句话：上游（`base` / `web-app` 与其余 bundle）装了哪些行，我们装了哪些行，差在哪。
//
// **这不是红判据**：差集里的每一项都是**待判断**的候选——有些上游行我们有意不装（`im-bundle` /
// `plugin-market-bundle` 这类），有些行换了实现（`without` 掉官方行、装自己的同名能力）。所以这里只算事实，
// 判断留给 `assembly-exceptions.ts` 的具名例外表与报告读者。
//
// 口径（为什么按**包名同构**算「同一件事」）：本仓每个扩展包都以 `@morlay/<名>` 覆盖上游 `@deepseek-ai/<名>`
// 的能力（`dsh-tool-fs` 对 `dsh-tool-fs`、`dsh-shell` 对 `dsh-shell`）。所以「我们装了这个能力」= 装配清单里
// 用到了一个 `@morlay/<名>` 包，而上游某个 bundle 的行里有一个 `@deepseek-ai/<名>`。名字不同构的行（上游有、
// 我们没有同名包）就是**遗漏候选**；反向（我们有、上游没有）就是**额外**。粗，但可机械复现，也不会把
// 「名字对上但实现不同」误判成装上了——那是评审要看的部分，不是工具的结论。
import { parse } from "oxc-parser";
import { isRecord, propertyOf } from "../shape.ts";
import { packageNameOf } from "./rules.ts";
import { assemblyFactsOf } from "./remote-claims.ts";

/** YAML 的两种引号：值外层是它们就去掉（这里用码点写，免得本文件自己被引号绕进去）。 */
const QUOTES: readonly string[] = [String.fromCharCode(39), String.fromCharCode(34)];

/** 一条装配行：`id` 是 patch 里按行寻址用的键（可能没有），`name` 是插件名。 */
export interface PluginRow {
  readonly id: string;
  readonly name: string;
}

/** 一条上游装配行（带上它出自哪个 bundle）。 */
export interface UpstreamRow extends PluginRow {
  /** bundle 的身份：`bundle/base`、`experimental/im-bundle` 这种 `家族/包` 形态。 */
  readonly bundle: string;
  /** 规范化后的能力名（{@link capabilityOf}）。 */
  readonly capability: string;
}

/** 我们自己的一行：装配清单用到的一个包 → 能力名。 */
export interface OurRow {
  readonly capability: string;
  /** 证据：`@morlay/<包>`（装配清单的 import），或 `bundle:@morlay/<包>`（我们自己的 bundle 包）。 */
  readonly source: string;
}

/** 被 `without(...)` 剔掉的一行。 */
export interface RemovedRow {
  /** 行身份（`class:<类名>`）。 */
  readonly row: string;
  /** 它是哪个包的行。 */
  readonly pkg: string;
  readonly capability: string;
}

/** 我们这边的全部事实。 */
export interface OurAssembly {
  readonly rows: readonly OurRow[];
  readonly removed: readonly RemovedRow[];
  /** 解析不出来的东西：**不能当通过**（报告里单独打印）。 */
  readonly unknown: readonly string[];
}

/** 一条遗漏候选（按能力去重）。 */
export interface MissingRow {
  readonly capability: string;
  /** 上游那份 patch 给它的 `id`（按行寻址用的键）。 */
  readonly id: string;
  /** 上游那份 patch 里的 `name:` 原文。 */
  readonly name: string;
  /** 它出现在哪些 bundle 里。 */
  readonly bundles: readonly string[];
}

/** 三份差集。 */
export interface AssemblyGap {
  /** 上游有、我们没有。 */
  readonly missing: readonly MissingRow[];
  /** 我们有、上游所有 bundle 都没有（自研或从别处来）：**只列出，不判断**。 */
  readonly extra: readonly OurRow[];
  /** 我们从上游 bundle 摘掉的（`without(...)`）：**有意**，不是遗漏。 */
  readonly removed: readonly RemovedRow[];
}

/**
 * 插件名 → 能力名：去 scope、去子路径（`@deepseek-ai/dsh-tool-fs/search` → `dsh-tool-fs`）。
 *
 * `cordis:group` 这类上游内建名原样保留（它们不是包，没有 scope 可去）。
 * @param name - 行里的 `name:` 值或包名。
 * @returns 能力名。
 */
export function capabilityOf(name: string): string {
  const pkg = packageNameOf(name.trim());
  const slash = pkg.indexOf("/");
  return slash === -1 ? pkg : pkg.slice(slash + 1);
}

/**
 * 去掉行尾注释（引号里的 `#` 不算：`!!js "…"` 是上游写表达式的方式）。
 * @param text - 行文本。
 * @returns 去掉注释的部分。
 */
export function stripTrailingComment(text: string): string {
  let quote = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (quote === "") {
      if (QUOTES.includes(char)) quote = char;
      else if (char === "#") return text.slice(0, index).trimEnd();
    } else if (char === quote) {
      quote = "";
    }
  }
  return text;
}

/**
 * 去掉 YAML 的外层引号。
 * @param value - 值原文。
 * @returns 去引号后的值。
 */
export function unquote(value: string): string {
  const trimmed = value.trim();
  const first = trimmed[0] ?? "";
  if (trimmed.length >= 2 && QUOTES.includes(first) && trimmed.endsWith(first)) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * 一个 patch 文件里的装配行（`name:` 值，附同一 mapping 的 `id:`）。
 *
 * **为什么不引 YAML 库**：要的是「哪几行声明了插件」，不是通用解析。上游 patch 的形态只有两种缩进
 * （顶层 `- insert:` 的行在 6 列、`cordis:group` 的 `config:` 里的行在 10 列），而 `config:` 里的**配置字段**
 * 也可能叫 `name:`——所以按「列表项 mapping 的键列」判，而不是按缩进碰运气：只有由 `- ` 开出来的 mapping
 * 的键才可能是行；`config:` 里的同名字段在更深的列上，不会被当成行。
 * @param source - patch 文件原文。
 * @returns 行（按出现顺序）。
 */
export function pluginRowsOf(source: string): readonly PluginRow[] {
  /** 文档顺序（父项先于它 `config:` 里的嵌套项：行在**读到 `name:` 的那一列**上排序）。 */
  const rows: { id: string; name: string; order: number }[] = [];
  /** 打开着的列表项：它的 `- ` 列与它的键列（key）。 */
  const open: {
    itemIndent: number;
    keyIndent: number;
    id: string;
    name: string;
    order: number;
  }[] = [];
  const close = (): void => {
    const item = open.pop();
    if (item !== undefined && item.name !== "") {
      rows.push({ id: item.id, name: item.name, order: item.order });
    }
  };
  for (const [order, raw] of source.split("\n").entries()) {
    const content = stripTrailingComment(raw).trim();
    if (content === "" || content.startsWith("#")) continue;
    const line = stripTrailingComment(raw);
    const indent = line.length - line.trimStart().length;
    // 缩进回到某项自己的列或更浅：那些项已结束。
    while (open.length > 0 && indent <= (open[open.length - 1]?.itemIndent ?? -1)) close();
    const item = open[open.length - 1];
    if (content === "-" || content.startsWith("- ")) {
      const afterDash = content === "-" ? "" : content.slice(2);
      const keyIndent =
        afterDash === "" ? -1 : indent + 2 + (afterDash.length - afterDash.trimStart().length);
      const opened = { itemIndent: indent, keyIndent, id: "", name: "", order };
      open.push(opened);
      if (afterDash !== "") recordKey(opened, afterDash.trim());
      continue;
    }
    if (item === undefined) continue;
    // `-` 后面没写键（mapping 开在下一行）：第一个更深的键决定键列。
    if (item.keyIndent < 0 && indent > item.itemIndent) item.keyIndent = indent;
    if (indent === item.keyIndent) recordKey(item, content);
  }
  while (open.length > 0) close();
  return rows
    .sort((left, right) => left.order - right.order)
    .map((row) => ({ id: row.id, name: row.name }));
}

/**
 * 记一个列表项 mapping 的键（只认 `id` 与 `name`，其余字段不看）。
 * @param item - 打开着的列表项。
 * @param content - 去缩进后的 `key: value` 文本。
 */
function recordKey(item: { id: string; name: string }, content: string): void {
  const match = /^(id|name):\s*(.*)$/u.exec(content);
  if (match === null) return;
  const value = unquote(match[2] ?? "");
  if ((match[1] ?? "") === "id") {
    item.id = value;
    return;
  }
  item.name = value;
}

/**
 * 应用装配清单的 import 表：本地名 → 包名（`import { provideShell } from "@morlay/dsh-shell/server"`
 * → `provideShell` → `@morlay/dsh-shell`）。
 *
 * 装配行在清单里只是本地名（`provideXxx` / 类名），包名只出现在 import 上：不建这张表，「我们装了什么」
 * 只能靠猜。
 * @param source - 清单文件原文。
 * @returns 本地名 → 包名。
 */
export async function importsOf(source: string): Promise<ReadonlyMap<string, string>> {
  const { program } = await parse("assembly.ts", source);
  const table = new Map<string, string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!isRecord(node) || typeof propertyOf(node, "type") !== "string") return;
    if (propertyOf(node, "type") === "ImportDeclaration") {
      const specifier = propertyOf(propertyOf(node, "source"), "value");
      const specifiers = propertyOf(node, "specifiers");
      if (typeof specifier === "string" && Array.isArray(specifiers)) {
        for (const entry of specifiers) {
          const local = propertyOf(propertyOf(entry, "local"), "name");
          if (typeof local === "string") table.set(local, packageNameOf(specifier));
        }
      }
    }
    for (const key of Object.keys(node)) {
      if (key === "type" || key === "parent") continue;
      walk(node[key]);
    }
  };
  walk(program);
  return table;
}

/**
 * 我们的装配事实：清单装上了哪些包、`without(...)` 剔掉了谁。
 * @param source - 清单文件原文（`apps/<应用>/src/*.provide.ts`）。
 * @returns 事实。
 */
export async function ourAssemblyOf(source: string): Promise<OurAssembly> {
  const imports = await importsOf(source);
  const facts = await assemblyFactsOf(source);
  const rows: OurRow[] = [];
  const seen = new Set<string>();
  const unknown: string[] = [];
  for (const name of facts.calls) {
    const pkg = imports.get(name);
    if (pkg === undefined) continue;
    const capability = capabilityOf(pkg);
    if (seen.has(capability)) continue;
    seen.add(capability);
    rows.push({ capability, source: pkg });
  }
  const removed: RemovedRow[] = [];
  for (const row of facts.withouts) {
    const local = row.startsWith("class:") ? row.slice("class:".length) : row;
    const pkg = imports.get(local);
    if (pkg === undefined) {
      unknown.push("`without(" + local + ")` 的来源包解析不出来（不是本文件的 import）");
      continue;
    }
    removed.push({ row, pkg, capability: capabilityOf(pkg) });
  }
  return { rows, removed, unknown };
}

/**
 * 差集：上游行 − 我们的能力（已扣除具名例外）。
 *
 * 例外由调用方给（bundle 级 / 能力级两级）：本文件不持有例外表——它是**装配层**的取舍，home 在
 * `assembly-exceptions.ts`。
 * @param input - 上游行、我们的装配、例外。
 * @returns 三份差集。
 */
export function assemblyGapOf(input: {
  readonly upstream: readonly UpstreamRow[];
  readonly ours: OurAssembly;
  readonly exceptedBundles: ReadonlySet<string>;
  readonly exceptedRows: ReadonlySet<string>;
}): AssemblyGap {
  const ours = new Set(input.ours.rows.map((row) => row.capability));
  // `without(...)` 摘掉的行是**有意**的：它不是遗漏候选，单独进 `removed`（报告里分栏列）。
  const removed = new Set(input.ours.removed.map((row) => row.capability));
  const upstreamCapabilities = new Set(input.upstream.map((row) => row.capability));
  const missing = new Map<string, { id: string; name: string; bundles: string[] }>();
  for (const row of input.upstream) {
    if (ours.has(row.capability)) continue;
    if (removed.has(row.capability)) continue;
    if (input.exceptedBundles.has(row.bundle)) continue;
    if (input.exceptedRows.has(row.capability)) continue;
    const entry = missing.get(row.capability) ?? { id: row.id, name: row.name, bundles: [] };
    if (!entry.bundles.includes(row.bundle)) entry.bundles.push(row.bundle);
    missing.set(row.capability, entry);
  }
  const extra = input.ours.rows.filter((row) => !upstreamCapabilities.has(row.capability));
  return {
    missing: [...missing.entries()].map(([capability, entry]) => ({ capability, ...entry })),
    extra,
    removed: input.ours.removed,
  };
}

/**
 * 上游 bundle 的身份 → 分层键（报告按它分组）：`bundle/base` → `bundle`，`experimental/x` → `experimental`。
 * @param bundle - `家族/包` 形态的 bundle 身份。
 * @returns 分层键。
 */
export function layerOf(bundle: string): string {
  const slash = bundle.indexOf("/");
  return slash === -1 ? bundle : bundle.slice(0, slash);
}
