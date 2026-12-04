import { constants } from "node:fs";
import { access, glob, readFile, readdir, writeFile } from "node:fs/promises";
import { parseSync } from "oxc-parser";
import { dirname, join, relative } from "node:path";
import { isRecordOf, recordFieldOf } from "./common.ts";

// **上游包 exports 清单**（`package-exports.json`）：几条判据的事实来源。
//
// 为什么要有这份生成物：「这一组的上游有没有 typert 产物」只在上游包的 `exports` 里
// （有 `./remote` 面 = 有产物），而 lint 期递归扫 `vendor/**`（几千目录）既慢又不稳。
// 所以在 `prebuild` 一次性生成成 JSON，lint 只读一份小文件。
//
// 落 `vendor/` 下：与 typert 产物同批、同生共死（重新 sync 就重生成）。

/** 一个上游包的清单条目。 */
interface UpstreamPackageEntry {
  /**
   * 相对上游根的包目录；**不在我们 workspace 里时是 `null`**。
   *
   * 那 6 个「装配面里有、但 `packages/<层>/<包>/package.json` 里没有」的包名（`rm` 步骤删掉的、第三方、
   * 或带子路径的说明符）也要进表：判据要能区分「上游有这个包但不在我们 workspace」与「上游没这个包」。
   */
  readonly dir: string | null;
  /** `exports` 的键（排序后）。 */
  readonly faces: readonly string[];
  /** 有没有 `./remote` 面（= 有没有 typert remote 产物）。 */
  readonly hasRemoteFace: boolean;
  /**
   * 有没有 `src/brand.ts`（包自己那份品牌铸造器模块）。
   *
   * 有它的包里 `CommandId(...)` 这类**具体**铸造器才存在（`@deepseek-ai/dsh-brand` 只有通用的
   * `brandString` / `brandNumber`，具体品牌名是各包自己声明的）。契约面要转出的就是这一份——
   * 没有它，契约面的品牌就只有类型、没有铸造器。
   */
  readonly hasBrandModule: boolean;
  /**
   * 品牌铸造器模块的路径；没有就是 `null`。
   *
   * 与 {@link hasBrandModule} 是同一件事的两种说法（一个是布尔、一个是路径），**两个都留**：
   * 判据常只想问「有没有」，而定位时又要路径。
   */
  readonly brandModulePath: string | null;
  /**
   * **包根里**的铸造器名（`export function TerminalSessionId(...): TerminalSessionId`）。
   *
   * 品牌铸造器有**两种位置**，这是第二种：不走单独的 `brand.ts`，直接写在 `src/index.ts`。
   * 上游实测：10 个包用 `src/brand.ts`（commands / llm / attachment / compaction / lsp / jobs /
   * computer-use / browser-use / webhook / llm-retry），3 个写在包根
   * （session-title / terminal / workspace）。
   *
   * 判定：`export function <Name>`，且**返回类型与参数类型都是同名品牌类型**；名字取不到时
   * 退回「以 `Id` / `Path` / `Key` 结尾」——**不猜**。
   */
  readonly brandCastFunctions: readonly string[];
  /** 哪些 bundle 的 insert 行点到它且**没 disabled**（排序后）。 */
  readonly activatedBy: readonly string[];
  /**
   * 这个包的**形态**（从包根 `src/index.ts` 的导出推）。
   *
   * 为什么这个字段要紧：上游的装配模型是「**契约不装配、实现才装配**」——
   * `dsh-shell` / `dsh-subprocess` 在任何 bundle 里都 0 命中，不是遗漏，是因为它们的包根只有
   * `export abstract class`（抽象面没法装）。而 `dsh-subprocess-local` 在 `base` 里，因为它是
   * `export class`。判「在不在装配面」必须先看形态，否则会把契约包当成「上游漏装了」。
   *
   * - `contract`：包根有 `export abstract class` 且没有具体 `export class`；
   * - `mixed`：两者都有（`dsh-sandbox` 这类：抽象面 + 默认实现）；
   * - `impl`：只有具体 `export class`；
   * - `plugin`：只有 `export function apply` / `export const name`（cordis 插件形态）；
   * - `values`：只有类型 / 常量 / 工具函数，没有类与插件入口。
   *
   * 判定只看**包根**（`src/index.ts`）：子路径的导出不算「这个包是干什么的」，
   * 那是消费者的选择。
   */
  readonly shape: "contract" | "mixed" | "impl" | "plugin" | "values";
  /**
   * 上游在 `Context` 上挂的服务（**host / client 分开**）。
   *
   * 键 = 服务名（`@Injectable({ name })` 就用它，**不从类名推**）；值 = 那个键的类型名
   * （`contract` 的投影基准）。该侧没有声明就是空对象，**两个键都不省**——「没有」与
   * 「有但不空」在判据里要能分开。
   *
   * 分侧依据是**声明所在目录**：`<pkg>/src/**` 且路径不含 `/src/client/` → `host`；
   * `<pkg>/src/client/**` → `client`。
   */
  readonly contextServices: {
    readonly host: Readonly<Record<string, string>>;
    readonly client: Readonly<Record<string, string>>;
  };
  /**
   * 我们拿这个包怎么办。
   *
   * `packages` 是**装配面 199 个包的完整事实**（不是「我们装了哪些」的记录），所以
   * `exclude` / `superseded` 的包**照样留着**，只在这里标出来——判据才能回答
   * 「这个包存在、我们明确不做」。
   *
   * 四档的**推导依据互不相同**，这一点是本字段的要害：
   *
   * - `installed`：**本仓某包的 deps / peerDeps / devDeps 声明了它**（唯一判据，看事实）；
   * - `excluded` / `superseded`：来自配置的两张理由表（我们**决定**的）；
   * - `uninstalled`：在装配面、但**没被声明、也没在任何表里**——**待定**。
   *   它是判据要回答的那个问题：「上游界面上有、我们没装」= 要么补，要么明确不做。
   *   **它是工单的来源，不是垃圾桶。**
   * - `not-in-workspace`：**在装配面、但上游 workspace 里没有这个包**（`rm` 步骤删掉的 / 第三方 /
   *   带子路径的说明符）。这类条目的 `dir` 是 `null`、`faces` 是空、能力字段全空——它只回答
   *   「装配面点了这个名字」，不回答「它有什么面」。
   *
   * **绝不能把「不在 exclude/superseded 里」当成 `installed`**：那会让「上游有、我们没装、也没说
   * 不做」的包假装被装了（实测会虚报 23 个），而它们恰恰是最该被看见的一档。
   */
  readonly usage:
    | "installed"
    | "excluded"
    | "superseded"
    | "uninstalled"
    | "not-in-workspace";
  /**
   * 这个包在上游是不是**试验性**的（`packages/experimental/*` 下的包）。
   *
   * 与 `usage` 是**两个维度**：`usage` 是「我们拿它怎么办」，这个字段是「上游自己怎么定位它」。
   * 为什么要单独记：试验性包的接口随时会变，装配它们等于把试验性依赖写进产品面。
   * 判据「装配面里的包如果是 experimental，必须有明确的 usage」靠这个字段能扫出来。
   */
  readonly experimental: boolean;
}

/** 生成物的形状。 */
export interface PackageExportsManifest {
  /** 包名 → 条目（按包名排序）。 */
  readonly packages: Readonly<Record<string, UpstreamPackageEntry>>;
  /** 被 bundle 默认激活、但我们**明确不做**的产品面 → 理由。 */
  readonly excluded: Readonly<Record<string, string>>;
  /** 被 bundle 默认激活、但我们**用自己的实现替换**了的包 → 替代者。 */
  readonly superseded: Readonly<Record<string, string>>;
}

/**
 * 一个包的形态（从包根 `src/index.ts` 的导出推）。
 *
 * **为什么要推导而不是配置**：上游的装配模型是「契约不装配、实现才装配」。
 * `dsh-shell` 在六个 bundle 里 0 命中不是遗漏——它的包根只有 `export abstract class`，
 * 抽象面没法装。判「在不在装配面」必须先看形态，否则会把契约包当成「上游漏装了」。
 * @param packageDir - 包目录绝对路径。
 * @returns 形态。
 */
async function shapeOf(packageDir: string): Promise<"contract" | "mixed" | "impl" | "plugin" | "values"> {
  const entry = join(packageDir, "src", "index.ts");
  const text = await readFile(entry, "utf8").catch(() => undefined);
  if (text === undefined) return "values";
  // oxlint-disable-next-line node/no-sync -- oxc-parser 只有同步入口（纯 CPU 解析，不碰 IO）
  const parsed = parseSync(entry, text, { sourceType: "module" });
  let hasAbstract = false;
  let hasConcrete = false;
  let hasPlugin = false;
  for (const statement of parsed.program.body) {
    if (statement.type !== "ExportNamedDeclaration" && statement.type !== "ExportDefaultDeclaration") continue;
    const declaration = statement.declaration;
    if (declaration === null || declaration === undefined) continue;
    if (declaration.type === "ClassDeclaration") {
      if (declaration.abstract === true) hasAbstract = true;
      else hasConcrete = true;
    }
    // cordis 插件的入口形态：`export function apply` 或 `export const name`。
    if (declaration.type === "FunctionDeclaration" && declaration.id?.name === "apply") hasPlugin = true;
    if (declaration.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === "Identifier" && declarator.id.name === "name") hasPlugin = true;
      }
    }
  }
  if (hasAbstract && hasConcrete) return "mixed";
  if (hasAbstract) return "contract";
  if (hasConcrete) return "impl";
  if (hasPlugin) return "plugin";
  return "values";
}
/**
 * 一个文件存不存在（不抛）。
 * @param file - 绝对路径。
 * @returns 存在为 true。
 */
async function fileExists(file: string): Promise<boolean> {
  try {
    await access(file, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 一个 `cordis.patch.yml` 里**默认激活**的包名。
 *
 * 判据（宁可少收，不可误判）：
 * - `insert[].name` 是包名；
 * - `disabled: true` → 不激活；
 * - `disabled: !!js "…"` → **一律当默认不激活**（我们不解释 JS 表达式）；
 * - 没有 `disabled` 键 → 激活。
 *
 * 不引入 YAML 解析器：这几行是稳定的小结构，按行扫足够；真引解析器会把
 * `!!js` 自定义标签当成语法错误。
 * @param text - `cordis.patch.yml` 全文。
 * @returns 默认激活的包名。
 */
function activatedNamesOf(text: string): string[] {
  const names: string[] = [];
  let currentName: string | undefined;
  let disabled = false;
  const flush = (): void => {
    if (currentName !== undefined && !disabled) names.push(currentName);
    currentName = undefined;
    disabled = false;
  };
  for (const line of text.split("\n")) {
    const nameMatch = /^\s*-?\s*name:\s*['"]?([^'"\s]+)['"]?\s*$/u.exec(line);
    if (nameMatch !== null) {
      // 新的一行：先把上一条收掉。
      flush();
      currentName = nameMatch[1];
      continue;
    }
    // `disabled: true` 与 `disabled: !!js "…"` 都算默认不激活（后者见注释：不解释表达式）。
    if (currentName !== undefined && /^\s*disabled:\s*\S/u.test(line)) {
      disabled = true;
      continue;
    }
    // 别的键换了一条 insert：收掉当前这条（`id` 开头也收，防漏）。
    if (/^\s*-\s*id:/u.test(line)) flush();
  }
  flush();
  return names;
}

/**
 * 一个 bundle 声明的解析结果：它的显示名与 `cordis.patch.yml` 的路径。
 */
interface ResolvedBundle {
  /** 显示名（进 `activatedBy`）：核心 bundle 用短名（`base`），功能包用包名的短段（`dsh-timeline`）。 */
  readonly label: string;
  /** `cordis.patch.yml` 相对上游根的路径。 */
  readonly patch: string;
}

/**
 * 解析一个 bundle 包名到它的 patch 路径。**两种机制**：
 *
 * 1. **核心 bundle**（`@deepseek-ai/dsh-base` / `dsh-web-app` 等六件）：它们的 `package.json` 在
 *    `patch` 阶段被删了——它们的依赖链（`apps/*` / `packages/sdk/*`）已被整条摘除，留着会让
 *    `pnpm install` 报「依赖了不在 workspace 的包」。按**短名**映射到 `packages/bundle/<短名>/`。
 * 2. **功能 bundle**（`@deepseek-ai/dsh-timeline` 这类，含 `experimental/*` 下的试验包）：读它的
 *    `package.json` 的 `dsh.bundle.patch`。
 *
 * 两者合起来才是完整装配面：核心给骨架，功能包给按需加载的能力。
 * @param dir - 上游根。
 * @param packageName - bundle 包名。
 * @returns 解析结果。
 * @throws 两种机制都找不到时（拼错了名字，不是「没这个 bundle」）。
 */
async function resolveBundle(dir: string, packageName: string): Promise<ResolvedBundle> {
  // 机制 1：核心 bundle（`@deepseek-ai/dsh-base` → `packages/bundle/base/`）。
  const shortName = packageName.replace("@deepseek-ai/dsh-", "");
  const corePath = "packages/bundle/" + shortName + "/cordis.patch.yml";
  if (await fileExists(join(dir, corePath))) return { label: shortName, patch: corePath };
  // 机制 2：功能 bundle（读它自己的 `package.json` 的 `dsh.bundle.patch`）。
  const manifests = glob("packages/**/package.json", {
    cwd: dir,
    exclude: (path) => path.includes("node_modules") || path.includes("/dist/"),
  });
  for await (const path of manifests) {
    const manifest: unknown = JSON.parse(await readFile(join(dir, path), "utf8"));
    if (!isRecordOf(manifest) || manifest["name"] !== packageName) continue;
    const bundle = recordFieldOf(recordFieldOf(manifest, "dsh") ?? {}, "bundle");
    const patch = bundle === undefined ? undefined : bundle["patch"];
    if (typeof patch !== "string") {
      throw new Error(
        "package-exports: bundle `" + packageName + "` 的 `dsh.bundle.patch` 不是字符串（清单写错了）",
      );
    }
    const packageDir = relative(dir, dirname(join(dir, path))).split("\\").join("/");
    return { label: shortName, patch: packageDir + "/" + patch.replace(/^\.\//u, "") };
  }
  throw new Error(
    "package-exports: bundle `" + packageName + "` 既不是核心 bundle（`packages/bundle/<短名>/`）" +
      "也不在 workspace 里（`dsh.bundle.patch`）——名字拼错了？",
  );
}

/**
 * 扫**配置里列的 bundle** 的 `cordis.patch.yml`，得到「包名 → 激活它的 bundle 名」。
 * @param dir - 上游根。
 * @param bundles - 配置里的 bundle 包名列表（装配面的定义就是这份列表）。
 * @returns 包名 → bundle 名列表。
 */
async function activationsOf(dir: string, bundles: readonly string[]): Promise<Map<string, string[]>> {
  const activations = new Map<string, string[]>();
  for (const packageName of bundles) {
    const resolved = await resolveBundle(dir, packageName);
    const text = await readFile(join(dir, resolved.patch), "utf8");
    for (const name of activatedNamesOf(text)) {
      const list = activations.get(name) ?? [];
      if (!list.includes(resolved.label)) list.push(resolved.label);
      activations.set(name, list);
    }
  }
  return activations;
}

/**
 * 本仓各包在 `deps` / `peerDeps` / `devDeps` / `optionalDeps` 里声明过的包名。
 *
 * 这是 `usage: "installed"` 的**唯一判据**：声明了才算装了。
 * 不能拿「不在 exclude/superseded 里」当 installed——那会把「上游有、我们没装、也没说**不做**」的包
 * 假装成已装（实测会虚报 23 个）。
 * @param workspaceRoot - 仓库根（`packages/` 所在目录）。
 * @returns 声明过的包名。
 */
async function declaredNamesOf(workspaceRoot: string): Promise<ReadonlySet<string>> {
  const declared = new Set<string>();
  const layers = await readdir(join(workspaceRoot, "packages"), { withFileTypes: true }).catch(
    () => [],
  );
  for (const layer of layers) {
    if (!layer.isDirectory()) continue;
    const packages = await readdir(join(workspaceRoot, "packages", layer.name), {
      withFileTypes: true,
    }).catch(() => []);
    for (const pkg of packages) {
      if (!pkg.isDirectory()) continue;
      const manifestPath = join(workspaceRoot, "packages", layer.name, pkg.name, "package.json");
      const text = await readFile(manifestPath, "utf8").catch(() => undefined);
      if (text === undefined) continue;
      const manifest: unknown = JSON.parse(text);
      if (!isRecordOf(manifest)) continue;
      for (const field of [
        "dependencies",
        "peerDependencies",
        "devDependencies",
        "optionalDependencies",
      ]) {
        const table = recordFieldOf(manifest, field);
        if (table === undefined) continue;
        for (const name of Object.keys(table)) declared.add(name);
      }
    }
  }
  return declared;
}
/**
 * 包根（`src/index.ts`）里的品牌铸造器名。
 *
 * 品牌铸造器有**两种位置**：`src/brand.ts`（单独模块）与包根（直接写在 `src/index.ts`）。
 * 这是第二种的探测：`export function <Name>`，且**返回类型与参数类型都是同名品牌类型**
 * （`export function TerminalSessionId(value: string): TerminalSessionId`）。
 * 名字取不到时退回「以 `Id` / `Path` / `Key` 结尾」——**不猜别的形态**。
 * @param packageDir - 包目录绝对路径。
 * @returns 铸造器名（按字母序）。
 */
async function brandCastFunctionsOf(packageDir: string): Promise<string[]> {
  const entry = join(packageDir, "src", "index.ts");
  const text = await readFile(entry, "utf8").catch(() => undefined);
  if (text === undefined) return [];
  // oxlint-disable-next-line node/no-sync -- oxc-parser 只有同步入口（纯 CPU 解析，不碰 IO）
  const parsed = parseSync(entry, text, { sourceType: "module" });
  if (!isRecordOf(parsed.program)) return [];
  const names: string[] = [];
  for (const statement of listOfNodes(parsed.program["body"])) {
    if (statement["type"] !== "ExportNamedDeclaration") continue;
    const declaration = statement["declaration"];
    if (!isRecordOf(declaration) || declaration["type"] !== "FunctionDeclaration") continue;
    const id = declaration["id"];
    const name = isRecordOf(id) ? id["name"] : undefined;
    if (typeof name !== "string") continue;
    // 返回类型与首个参数类型都是同名类型 → 是铸造器。
    const returnName = textOfTypeName(
      isRecordOf(declaration["returnType"]) ? declaration["returnType"]["typeAnnotation"] : undefined,
    );
    const firstParam = listOfNodes(declaration["params"])[0];
    const paramName =
      firstParam === undefined ? undefined : nameTextOf(firstParam["typeAnnotation"]);
    if (returnName === name || paramName === name) {
      names.push(name);
      continue;
    }
    // 名字取不到：只退回「以 Id / Path / Key 结尾」，不猜别的。
    if (/(?:Id|Path|Key)$/u.test(name)) names.push(name);
  }
  return names.sort();
}
/**
 * 一个上游包里 `Context` 上挂的服务（host / client 分开）。
 *
 * 口径：
 * - **只认** `declare module "@deepseek-ai/cordis"` 里的 `interface Context` 成员；
 *   别的 `declare module`（`"<包名>/client"` 这类槽位参数表）一律不看——它们声明的是参数表，不是服务；
 * - 类型名取成员类型标注的**首个标识符**（`import("x").Y` 这种记成 `"import"`，与现状一致）；
 * - 分侧按**声明所在目录**：`src/client/**` → client，其余 `src/**` → host；
 * - **按侧去重、不跨侧**：同名键后写覆盖先写（上游戏实测 client 侧 `remote` 有两处——`api/gateway` 与
 *   `api/remotes`——去重后 client 48 个键；不去重是 49）。
 * - 键按字典序排序（两次跑字节一致）。
 * @param packageDir - 包目录绝对路径。
 * @returns 两侧的服务表（没有声明的那侧是空对象）。
 */
async function contextServicesOf(packageDir: string): Promise<{
  host: Record<string, string>;
  client: Record<string, string>;
}> {
  const host: Record<string, string> = {};
  const client: Record<string, string> = {};
  for (const file of await sourceFilesUnder(join(packageDir, "src"))) {
    // **分侧按目录**：`src/client/**` 是浏览器侧，其余是宿主侧。
    const side = file.split("\\").join("/").includes("/src/client/") ? client : host;
    const text = await readFile(file, "utf8");
    // oxlint-disable-next-line node/no-sync -- oxc-parser 只有同步入口（纯 CPU 解析，不碰 IO）
    const parsed = parseSync(file, text, { sourceType: "module" });
    if (!isRecordOf(parsed.program)) continue;
    for (const statement of listOfNodes(parsed.program["body"])) {
      if (statement["type"] !== "TSModuleDeclaration") continue;
      // 模块名：字符串字面量在 `id.value` 上（`declare module "x"`）。
      const moduleId = statement["id"];
      const moduleName = isRecordOf(moduleId) ? moduleId["value"] : undefined;
      if (moduleName !== "@deepseek-ai/cordis") continue;
      const body = statement["body"];
      if (!isRecordOf(body) || body["type"] !== "TSModuleBlock") continue;
      for (const nested of listOfNodes(body["body"])) {
        if (nested["type"] !== "TSInterfaceDeclaration") continue;
        const id = nested["id"];
        if (!isRecordOf(id) || id["name"] !== "Context") continue;
        const interfaceBody = nested["body"];
        if (!isRecordOf(interfaceBody)) continue;
        for (const member of listOfNodes(interfaceBody["body"])) {
          if (member["type"] !== "TSPropertySignature") continue;
          const key = nameTextOf(member["key"]);
          if (key === undefined) continue;
          // **按侧去重、不跨侧**：同名键后写覆盖先写（一个包里两处声明同一个键时，后者胜）。
          // 跨侧绝不去重——`jobs` / `sessions` / `actionCards` 这些两侧都有，但那是**两个不同的
          // 服务**（宿主 `JobRegistry` vs 客户端那份）。这也正是 `{host, client}` 必须分栏的原因。
          side[key] = firstIdentifierOf(member);
        }
      }
    }
  }
  return { host: sortedRecord(host), client: sortedRecord(client) };
}

/**
 * 递归列一个目录下的 `.ts`（跳过 `node_modules` / `dist`）。
 * @param dir - 目录绝对路径。
 * @returns 文件绝对路径。
 */
async function sourceFilesUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await sourceFilesUnder(path)));
      continue;
    }
    if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) found.push(path);
  }
  return found;
}

/**
 * 数组里所有对象项（非对象项丢掉）。
 * @param value - 候选数组。
 * @returns 对象项。
 */
function listOfNodes(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecordOf) : [];
}

/**
 * 属性键的文本（标识符取 `name`，字符串字面量取 `value`）。
 * @param key - `key` 节点。
 * @returns 文本；取不到时 `undefined`。
 */
function nameTextOf(key: unknown): string | undefined {
  if (!isRecordOf(key)) return undefined;
  const name = key["name"];
  if (typeof name === "string") return name;
  const value = key["value"];
  return typeof value === "string" ? value : undefined;
}

/**
 * 成员类型标注里的**首个标识符**（`X` → `"X"`；`import("x").Y` → `"import"`，与现状一致）。
 * @param member - `TSPropertySignature` 节点。
 * @returns 名字；取不到时 `"unknown"`。
 */
function firstIdentifierOf(member: Record<string, unknown>): string {
  const annotation = member["typeAnnotation"];
  const typeNode = isRecordOf(annotation) ? annotation["typeAnnotation"] : undefined;
  if (!isRecordOf(typeNode)) return "unknown";
  // 直接是引用：`TSTypeReference` 的名字在 `typeName` 上。
  if (typeNode["type"] === "TSTypeReference") return textOfTypeName(typeNode["typeName"]) ?? "unknown";
  // `import("x").Y`：`TSImportType`（与现状一致记成 "import"）。
  if (typeNode["type"] === "TSImportType") return "import";
  // 其余形态（联合 / 交叉 / 内联对象 / 数组）：取首个标识符。
  let found: string | undefined;
  const visit = (value: unknown): void => {
    if (found !== undefined) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!isRecordOf(value)) return;
    const name = value["name"];
    if (typeof name === "string") {
      found = name;
      return;
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(typeNode);
  return found ?? "unknown";
}

/**
 * 类型引用的名字（`Identifier` 或 `TSQualifiedName`）。
 * @param typeName - `typeName` 节点。
 * @returns 名字；取不到时 `undefined`。
 */
function textOfTypeName(typeName: unknown): string | undefined {
  if (!isRecordOf(typeName)) return undefined;
  const name = typeName["name"];
  if (typeof name === "string") return name;
  const left = textOfTypeName(typeName["left"]);
  const right = textOfTypeName(typeName["right"]);
  return left === undefined || right === undefined ? undefined : left + "." + right;
}

/**
 * 按字典序重建一张记录（生成物要能两次跑字节一致）。
 * @param record - 记录。
 * @returns 排序后的记录。
 */
function sortedRecord(record: Record<string, string>): Record<string, string> {
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(record).sort()) {
    const value = record[key];
    if (value !== undefined) sorted[key] = value;
  }
  return sorted;
}
/**
 * 生成上游包清单。
 * @param dir - 上游根（`vendor/deepseek-harness`）。
 * @param step - 步骤声明（生成物路径与排除表）。
 * @throws `exclude` 里写了但没被任何 bundle 激活的包（配置写错了，不是遗漏）。
 */
export async function writePackageExportsManifest(
  dir: string,
  step: {
    readonly type: "package-exports";
    readonly file: string;
    /**
     * **装配面的定义**：这份 bundle 包名列表叠起来的结果就是装配面。
     *
     * 加一个试验性包（`@deepseek-ai/dsh-timeline` 这类）就是往这里加一行——它的
     * `dsh.bundle.patch` 会被读进来，行里装的包一并进清单。这就是「加载试验包的配置入口」。
     */
    readonly bundles: readonly string[];
    readonly exclude: Record<string, string>;
    readonly superseded: Record<string, string>;
  },
): Promise<void> {
  const activations = await activationsOf(dir, step.bundles);
  // `usage: "installed"` 的判据：本仓某包声明了它。`packages/` 在仓库根（上游根的上一级）。
  const declared = await declaredNamesOf(join(dir, "..", ".."));
  const packages: Record<string, UpstreamPackageEntry> = {};
  const manifests = glob("packages/**/package.json", {
    cwd: dir,
    exclude: (path) => path.includes("node_modules") || path.includes("/dist/"),
  });
  for await (const path of manifests) {
    const manifest: unknown = JSON.parse(await readFile(join(dir, path), "utf8"));
    if (!isRecordOf(manifest)) continue;
    const name = manifest["name"];
    if (typeof name !== "string") continue;
    const activatedBy = activations.get(name);
    // **收全上游 workspace 的每个包**——这份清单是「上游源码的映射」，不是「我们装了哪些」的记录。
    //
    // 方向不能反：**上游 → 本仓**（映射 + 我们用 `usage` 标注怎么办），不是「本仓声明了什么 → 反过来
    // 扩充清单」。后者会把清单变成「我们关注的包」，丢掉「上游还有哪些我们没碰过」这个事实——
    // 而后者恰恰是判据要回答的问题（`uninstalled` / 待评估的面全靠它）。
    //
    // 所以这里**不过滤**。过滤只发生在消费侧：判据想看装配面就按 `activatedBy` 非空筛，
    // 想看我们在用的就按 `usage` 筛。
    const exportsField = recordFieldOf(manifest, "exports") ?? {};
    const faces = Object.keys(exportsField).sort();
    const packageDir = relative(dir, dirname(join(dir, path))).split("\\").join("/");
    packages[name] = {
      dir: packageDir,
      faces,
      hasRemoteFace: faces.includes("./remote"),
      // 品牌铸造器有**两种位置**：`src/brand.ts`（单独模块）与包根（`export function XxxId`）。
      // 两个字段各说一件事：有没有（布尔）、在哪 / 叫什么（判据定位要用）。
      hasBrandModule: await fileExists(join(dir, packageDir, "src", "brand.ts")),
      brandModulePath: (await fileExists(join(dir, packageDir, "src", "brand.ts")))
        ? "src/brand.ts"
        : null,
      brandCastFunctions: await brandCastFunctionsOf(join(dir, packageDir)),
      activatedBy: [...(activatedBy ?? [])].sort(),
      shape: await shapeOf(join(dir, packageDir)),
      contextServices: await contextServicesOf(join(dir, packageDir)),
      // **按事实推**：本仓有包声明它才算 installed，否则是 uninstalled（待定，工单来源）。
      // 下面两张理由表把它改写成 excluded / superseded（那是我们的**决定**，优先于事实）。
      // **`usage` 只回答「我们拿它怎么办」**，不混「在不在装配面」——后者是 `activatedBy` 的事实。
      //
      //   installed    本仓某包的 deps / peerDeps / devDeps 声明了它（唯一判据，看事实）；
      //   uninstalled  本仓没声明（待定：要么补，要么明确不做）—— **工单来源，不是垃圾桶**；
      //   下面两张理由表把 excluded / superseded 覆盖上来（那是我们的**决定**，优先于事实）。
      //
      // 想知道「上游装了、我们没装」就问 `activatedBy.length > 0 && usage === "uninstalled"`；
      // 想找「契约包为什么不在装配面」就看 `shape`（`contract` 本来就不装配）。
      usage: declared.has(name) ? "installed" : "uninstalled",
      // 上游自己的定位：`packages/experimental/*` 下的包接口随时会变，装配它们等于把试验性依赖
      // 写进产品面。与 `usage` 是两个维度：`usage` 是「我们怎么办」，这是「上游怎么定位」。
      experimental: packageDir.startsWith("packages/experimental/"),
    };
  }

  // **装配面点了名、但上游 workspace 里没有这个包** → 也要进表，记 `not-in-workspace`。
  //
  // 三种来源：`patch` 阶段的 `rm` 步骤删掉的（`packages/bundle/*`、`context/harness-dev-context`、
  // `client/remote-connection`）、第三方包（`@deepseek-ai/cordis-plugin-timer`）、带子路径的说明符
  // （`dsh-tool-subagent/model-selection-settings`、`dsh-web-app/startup`）。
  //
  // 为什么要有这一档：判据要能区分「上游有这个包、但不在我们 workspace」与「上游根本没这个包」——
  // 前者是 sync 的裁剪结果（可复盘），后者是拼错了名字。
  // （只有装配面点名的才进这一档——本仓声明却不在 workspace 的包是拼错了名字，该在别的判据里报。）
  for (const name of [...activations.keys()].sort()) {
    if (packages[name] !== undefined) continue;
    packages[name] = {
      dir: null,
      faces: [],
      hasRemoteFace: false,
      hasBrandModule: false,
      brandModulePath: null,
      brandCastFunctions: [],
      activatedBy: [...(activations.get(name) ?? [])].sort(),
      shape: "values",
      contextServices: { host: {}, client: {} },
      usage: "not-in-workspace",
      experimental: false,
    };
  }

  // **两张表的语义互斥**：同一包不能既「不做」又「替换」——写错就终止。
  const bothSides = Object.keys(step.exclude).filter((name) => name in step.superseded);
  if (bothSides.length > 0) {
    throw new Error(
      "upstream-packages: 这些包同时在 `exclude` 与 `superseded` 里（一个是不做、一个是替换）：" +
        bothSides.join(", "),
    );
  }
  // **不在装配面的条目直接忽略**：那两张表只对装配面（base ∪ web-app）里的包有意义。
  // **不剔出 `packages`**：它是「上游有哪些包、各有什么面」的**事实源**，不是「我们装了哪些」的记录。
  // `exclude` / `superseded` 的包照样留着（`usage` 标记），判据才能回答「这个包存在、我们明确不做」。
  // 理由表另出一份，因为那要能 diff。
  const excluded = { ...step.exclude };
  for (const name of Object.keys(excluded)) {
    const entry = packages[name];
    if (entry !== undefined) packages[name] = { ...entry, usage: "excluded" };
  }
  const superseded = { ...step.superseded };
  for (const name of Object.keys(superseded)) {
    const entry = packages[name];
    if (entry !== undefined) packages[name] = { ...entry, usage: "superseded" };
  }

  const sorted: Record<string, UpstreamPackageEntry> = {};
  for (const name of Object.keys(packages).sort()) {
    const entry = packages[name];
    if (entry !== undefined) sorted[name] = entry;
  }
  const excludedSorted: Record<string, string> = {};
  for (const name of Object.keys(excluded).sort()) {
    const reason = excluded[name];
    if (reason !== undefined) excludedSorted[name] = reason;
  }

  const supersededSorted: Record<string, string> = {};
  for (const name of Object.keys(superseded).sort()) {
    const by = superseded[name];
    if (by !== undefined) supersededSorted[name] = by;
  }

  const manifest: PackageExportsManifest = {
    packages: sorted,
    excluded: excludedSorted,
    superseded: supersededSorted,
  };
  const target = join(dir, step.file);
  // **不带时间戳、不带绝对路径**：生成物要能两次跑出同一份字节（便于 diff 与判据比对）。
  await writeFile(target, JSON.stringify(manifest, null, 2) + "\n");
  const countOf = (usage: string): number =>
    Object.values(sorted).filter((entry) => entry.usage === usage).length;
  const remoteCount = Object.values(sorted).filter((entry) => entry.hasRemoteFace).length;
  console.log(
    "[steps] package-exports: " +
      String(Object.keys(sorted).length) +
      " 个包（其中 " +
      String(remoteCount) +
      " 个有 ./remote 面）；usage 分布：installed " +
      String(countOf("installed")) +
      " / excluded " +
      String(countOf("excluded")) +
      " / superseded " +
      String(countOf("superseded")) +
      " / uninstalled " +
      String(countOf("uninstalled")) +
      " / not-in-workspace " +
      String(countOf("not-in-workspace")),
  );
  // **`uninstalled` 是工单，不许悄悄消失**：它是「上游界面上有、我们没装、也没说**不做**」。
  // 变成 0 是好消息（缺口都补完了），但**必须说出来**——静默归零意味着它被误判成 installed 了。
  console.log(
    "[steps] package-exports: uninstalled: " +
      String(countOf("uninstalled")) +
      " 个（待定工单：要么补、要么明确不做）",
  );
}
