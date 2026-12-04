// **值面判据**（三条规则 + 一份纯工具包白名单），同一套 AST 输入。
//
// 面的划分（定稿口径，见 `.agents/standards/how-to-write.md` 的「域包的三层」）：
//
//   root       默认实现 `*Default`、host 能力服务、装配函数 `provideXxx()`、宿主侧用的上游值转出
//   contract/  契约令牌、两端共用形状、类型守卫、**`src/brand.ts` 的 re-export（唯一家）**
//   endpoint/  `@RemoteGroup` 契约、`@RemoteMethod` 方法面、wire 形状、组名函数、`*/remote`（loadTypertRemote）
//   server/    **只有两样**：端点契约的服务端实现、api 注册行（`typert.remotes.register`）
//   ui/        `@RemoteClient()` 客户端形态 + `$mount`、UI 组件/槽位、**`dsh-client-ui-*` 的唯一去处**
//
// ## 规则 1：`dsh-client-ui-*` 只许出现在 `ui/`
//
// 上游的浏览器 UI 行是**浏览器半专属**：它们 import React、DOM、槽位注册表。放到 server/ 或包根，
// 那份渲染链就会被拖进宿主进程的模块图（`vendor/**` 里的 client 包在 node 侧不一定装得上）。
//
// ## 规则 2：`ui/` 不得**值**引 `@deepseek-ai/*` 的包根
//
// 「包根」= 说明符恰好是 `@deepseek-ai/<pkg>`（没有第二段）。值引包根等于把**宿主运行时**拖进
// 浏览器 bundle：包根 index 会带上服务类、node 内建、cordis 注册副作用。用户原话：
// 「root 文件被引入到前端，还是值面的问题……归根到底是你审计规则还不够严格」。
//
// 允许：import type / export type（擦除）、子面（`/types` `/client` `/remote` `/src/*`）、
// 适配行（本地名出现在 `fromCordis(...)` 实参里——值引是必需的）、**白名单包**（见下）。
//
// ## 规则 3：`src/brand.ts` 只许出现在 `contract/`
//
// 品牌铸造器（`CommandId` / `CommandDefinitionId` / `brandString`）是**运行期恒等的纯值**，它们的
// home 是各包 `src/contract/` 里的一次 re-export。别的面各自直连 `@deepseek-ai/*/src/brand.ts`，
// 「品牌从哪来」就散成 N 处；只上规则 2 而不同时上这条，还会把人从包根赶到 `src/brand.ts`。
//
// ## 纯工具包白名单
//
// 有些上游包是**零依赖纯函数包**（`@deepseek-ai/dsh-brand`：整个 `src/index.ts` 只有类型与恒等
// 函数，不 import cordis、不 import `node:`）。值引它们不会拖任何宿主运行时，用户原话：
// 「`@morlay/dsh-brand` 是纯工具包，这种是白名单不校验的」。
//
// **白名单不靠人记**：`__tests__/value-face-whitelist.spec.ts` 自动校验每个成员的 `src/index.ts`
// 不引 cordis / `node:` / 其它上游包。把不满足的包加进来，那条 spec 当场红。
import { parse } from "oxc-parser";
import { isAstNode, propertyOf, stringOf } from "../shape.ts";

/** 一份待判的源文件。 */
export interface ValueFaceSource {
  /** 仓库相对路径（`/` 分隔）。 */
  readonly file: string;
  /** 源码全文。 */
  readonly source: string;
}

/** 命中的是哪一条规则。 */
export type ValueFaceRule = "client-ui-face" | "package-root" | "brand";

/** 一处违规。 */
export interface ValueFaceViolation {
  /** 仓库相对路径。 */
  readonly file: string;
  /** 违规的说明符。 */
  readonly specifier: string;
  /** 行号（1 起）。 */
  readonly line: number;
  /** 该行原文（去掉首尾空白）。 */
  readonly text: string;
  /** 命中的规则。 */
  readonly rule: ValueFaceRule;
  /** 建议的替代面（报告要能直接告诉读者往哪改）。 */
  readonly suggestion: string;
}

/** 一次判定的结果。 */
export interface ValueFaceReport {
  /** 判过的源文件数（自检：0 说明判据没跑起来）。 */
  readonly files: number;
  /** 判过的浏览器半文件数（规则 2 的适用范围，单独计一次给自检）。 */
  readonly browserFiles: number;
  readonly violations: readonly ValueFaceViolation[];
}

/**
 * **纯工具包白名单**：零依赖纯函数包，值引它们的包根不会拖任何宿主运行时。
 *
 * 加进来必须同时满足三条（`__tests__/value-face-whitelist.spec.ts` 自动校验）：
 * ① `src/index.ts` 不 import `@deepseek-ai/cordis`；② 不 import `node:`；
 * ③ 不 import 任何其它 `@deepseek-ai/*`（值位置）。
 */
export const PURE_UTILITY_PACKAGES: readonly string[] = ["@deepseek-ai/dsh-brand"];

/** 浏览器半的目录（`ui` 与 `client` 是同一件事的两个名字）。 */
const BROWSER_FACE = /(^|[\\/])src[\\/](ui|client)[\\/]/u;

/** `contract` 面。 */
const CONTRACT_FACE = /(^|[\\/])src[\\/]contract[\\/]/u;

/** 上游包名：`@deepseek-ai/<pkg>` 恰好两段（没有子路径）。 */
const UPSTREAM_PKG = /^@deepseek-ai\/[^/]+$/u;

/**
 * 上游浏览器的 UI 行（`dsh-client-ui-*`）——**包名**判，不看子路径。
 *
 * 实际写法几乎都是子面（`…/client`、`…/src/client/x.tsx`），所以判包名而不是判包根：
 * 这些包的**每一档**都是浏览器面，放错面就是放错面。
 */
const CLIENT_UI_PKG = /^@deepseek-ai\/dsh-client-ui-[^/]+(\/|$)/u;

/** 品牌铸造器的子路径（规则 3 咬的那一个）。 */
const BRAND_SUBPATH = /^@deepseek-ai\/[^/]+\/src\/brand\.ts$/u;

/** 框架层：上游 client 包的**唯一本地承载者**，整棵豁免（与「上游包唯一化」同一条口径）。 */
const FRAMEWORK_OWNER = /^packages[\\/]zephyr[\\/]/u;

/**
 * 一个 import 声明里的本地名。
 * @param node - ImportDeclaration 节点。
 * @returns 本地名列表。
 */
function localNamesOf(node: unknown): string[] {
  const specifiers = propertyOf(node, "specifiers");
  if (!Array.isArray(specifiers)) return [];
  const names: string[] = [];
  for (const specifier of specifiers) {
    const local = stringOf(propertyOf(specifier, "local"), "name");
    if (local !== undefined) names.push(local);
  }
  return names;
}

/**
 * 这份源码里被 `fromCordis(...)` 用到的本地名（适配行的上游插件实参）。
 * @param program - 程序节点。
 * @returns 本地名集合。
 */
function adaptedLocalsOf(program: unknown): ReadonlySet<string> {
  const found = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!isAstNode(node)) return;
    if (node.type === "CallExpression") {
      const callee = propertyOf(node, "callee");
      if (stringOf(callee, "name") === "fromCordis") {
        const args = propertyOf(node, "arguments");
        if (Array.isArray(args)) {
          for (const arg of args) {
            const name = stringOf(arg, "name");
            if (name !== undefined) found.add(name);
          }
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "type" || key === "parent") continue;
      visit(value);
    }
  };
  visit(program);
  return found;
}

/**
 * 一条违规的建议替代面。
 * @param specifier - 上游说明符。
 * @param rule - 命中的规则。
 * @returns 给读者的下一步。
 */
function suggestionOf(specifier: string, rule: ValueFaceRule): string {
  if (rule === "brand") {
    return (
      "品牌铸造器只该有 contract 一处 home：改从本仓 `@morlay/<pkg>/contract` 取" +
      "（缺哪个铸造器就在那个包的 contract 面 re-export 一次）"
    );
  }
  if (rule === "client-ui-face") {
    return (
      "`" +
      specifier +
      "` 是**浏览器半专属**的上游 UI 行（React / DOM / 槽位注册表）：只能出现在 `src/ui/`（或 `src/client/`）。" +
      "宿主侧要用它的逻辑，就把那段逻辑搬到本包的 host 能力服务里，别 import 浏览器行"
    );
  }
  return (
    "值引上游包根会把宿主运行时拖进浏览器 bundle：改用子面 `" +
    specifier +
    "/types`（纯形状）或 `" +
    specifier +
    "/client`（浏览器面）；品牌铸造器改从 `@morlay/" +
    (specifier.split("/")[1] ?? "<pkg>") +
    "/contract` 取"
  );
}

/**
 * 判三条值面规则。
 * @param sources - 待判的源文件（生产代码；调用方已剪掉 __tests__）。
 * @returns 判过的文件数、浏览器半文件数与违规。
 */
export async function findValueFaceViolations(
  sources: readonly ValueFaceSource[],
): Promise<ValueFaceReport> {
  const violations: ValueFaceViolation[] = [];
  let files = 0;
  let browserFiles = 0;
  const whitelist = new Set(PURE_UTILITY_PACKAGES);
  for (const source of sources) {
    files += 1;
    // 框架层是上游 client 包的唯一本地承载者：整棵豁免（与「上游包唯一化」同口径）。
    const frameworkOwner = FRAMEWORK_OWNER.test(source.file);
    const browser = BROWSER_FACE.test(source.file);
    const contract = CONTRACT_FACE.test(source.file);
    if (browser) browserFiles += 1;
    const { program } = await parse(source.file, source.source);
    const adapted = adaptedLocalsOf(program);
    const lineOf = lineAtOf(source.source);
    const report = (specifier: string, at: number, rule: ValueFaceRule): void => {
      violations.push({
        file: source.file,
        specifier,
        line: lineOf(at),
        text: lineTextAt(source.source, at),
        rule,
        suggestion: suggestionOf(specifier, rule),
      });
    };
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      if (!isAstNode(node)) return;
      if (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration") {
        const specifier = stringOf(propertyOf(node, "source"), "value") ?? "";
        const at = offsetOf(node);
        const kind = stringOf(node, "importKind") ?? stringOf(node, "exportKind");
        const specifiers = propertyOf(node, "specifiers");
        const hasValueSpecifier =
          !Array.isArray(specifiers) ||
          specifiers.length === 0 ||
          specifiers.some(
            (item) => (stringOf(item, "importKind") ?? stringOf(item, "exportKind")) !== "type",
          );
        const value = kind !== "type" && hasValueSpecifier;
        if (specifier === "" || frameworkOwner) return;
        // 规则 1：`dsh-client-ui-*` 的**值**引用只许在 `ui/`（`src/ui/**`、`src/client/**`）。
        //
        // **只看值位置**：拖宿主运行时进 bundle 的是值；`import type` 擦除后零痕迹，而 `contract/`
        // 恰恰是放「两端共用形状类型」的地方（`import type { UiSessionService }` 就是那里的正当用法）。
        // 判据只看值，与规则 2 同一口径。
        if (value && CLIENT_UI_PKG.test(specifier) && !browser) {
          // 适配行豁免（与规则 2 同一口径）：那个本地名进了 `fromCordis(...)` 实参，值引必需。
          const names = localNamesOf(node);
          const isAdapted = names.length > 0 && names.every((name) => adapted.has(name));
          if (!isAdapted) {
            report(specifier, at, "client-ui-face");
            return;
          }
        }
        // 规则 2：浏览器半**值**引上游包根（白名单与适配行除外）。
        if (value && browser && UPSTREAM_PKG.test(specifier) && !whitelist.has(specifier)) {
          const names = localNamesOf(node);
          const isAdapted = names.length > 0 && names.every((name) => adapted.has(name));
          if (!isAdapted) report(specifier, at, "package-root");
        }
        // 规则 3：`src/brand.ts` 只许出现在 `contract/`。
        if (BRAND_SUBPATH.test(specifier) && !contract) report(specifier, at, "brand");
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === "type" || key === "parent") continue;
        visit(value);
      }
    };
    visit(program);
  }
  return {
    files,
    browserFiles,
    violations: violations.sort((l, r) => (l.file + l.line).localeCompare(r.file + r.line)),
  };
}

/**
 * 节点在源码里的偏移。
 * @param node - AST 节点。
 * @returns 偏移；读不到给 0。
 */
function offsetOf(node: unknown): number {
  const start = propertyOf(node, "start");
  return typeof start === "number" ? start : 0;
}

/**
 * 偏移 → 行号（1 起）。
 * @param source - 源码。
 * @returns 换算函数。
 */
function lineAtOf(source: string): (offset: number) => number {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") starts.push(index + 1);
  }
  return (offset: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((starts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

/**
 * 偏移所在那一行的原文（去掉首尾空白）。
 * @param source - 源码。
 * @param offset - 偏移。
 * @returns 该行。
 */
function lineTextAt(source: string, offset: number): string {
  const start = source.lastIndexOf("\n", offset - 1) + 1;
  const end = source.indexOf("\n", offset);
  return source.slice(start, end === -1 ? source.length : end).trim();
}
