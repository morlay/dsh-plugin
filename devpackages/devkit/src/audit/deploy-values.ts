// 部署值不在包内读：包只能从装配面（`AppEnv`）拿数据根，不能自己算 dsh 的 home、不能自己拼第二条数据根。
//
// **为什么是工具**：红线③原来只靠 `rg 'process.env' apps` 守着，而那只看得见**直接读环境**。包内更常见
// 的写法是**间接读**——`dshHomePath()` / `resolveDshHome()` / `homedir()`，它们背后一样是进程环境，但 rg
// 那条判据永远抓不到。`configurable-sandbox` 与 `session-mode` 两处就是这么漏进真机的：包按 `$DSH_HOME`
// 算自己的数据根，用例再设 `process.env["DSH_HOME"]` 绕过去——换一台机器就是读、写开发机的 `~/.dsh`。
//
// **判据范围**：只管**上层**（`packages/agent` · `packages/agent-ex` · `packages/dsh-bundle`）的生产代码。
// 框架层（`packages/zephyr/**`）与桌面壳 / 打包器（`packages/zephyr-desktop/**`）**就是部署值的产生者**：
// 它们算 xdg 根、拿家目录、读启动参数是职责，判它们等于判「谁允许你产生这个值」。装配层（`apps/**`）的
// 读点唯一性由 `apps/AGENTS.md` 红线③单独判（现状恰好 1 处）。
//
// **不判 `process.env` 本身**：包内那两处（provider 的 `apiKeyEnv`、沙箱规则的 `{{ env.X }}` 模板展开）
// 不是「数据根」这类部署值，套进来只会多两条与被判事实无关的红。本判据判的是**间接读 home** 这一类：
// `dshHomePath` / `resolveDshHome` / `homedir` 的导入与调用，以及 `"DSH_HOME"` 字面量。
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "oxc-parser";
import { astNodeOf, propertyOf, stringOf } from "../shape.ts";

/** AST 节点（ESTree 形态，字段取法与 `package-audit.ts` 同）。 */
interface AstNode {
  readonly type: string;
  readonly start?: number;
  readonly [key: string]: unknown;
}

/**
 * 判据：值是不是 AST 节点（带字符串 `type`）。
 * @param value - 任意值。
 * @returns 是不是节点。
 */
function isNodeLike(value: unknown): value is AstNode {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "type") === "string";
}

/**
 * 取一串 AST 节点（不是数组或元素不是节点时给空数组）。
 * @param value - 读到的值。
 * @returns 节点数组。
 */
function nodesOf(value: unknown): readonly AstNode[] {
  return Array.isArray(value) ? value.filter(isNodeLike) : [];
}

/**
 * 节点的起始偏移（没有就给 0）。
 * @param node - 节点。
 * @returns 偏移。
 */
function startOf(node: AstNode): number {
  const start = Reflect.get(node, "start");
  return typeof start === "number" ? start : 0;
}
/** 一条部署值读点违规。 */
export interface DeployViolation {
  /** 相对仓库根的路径（`/` 分隔）。 */
  readonly file: string;
  /** 1-based 行号。 */
  readonly line: number;
  /** 命中的写法（`dshHomePath()` / `import homedir` / `字面量 DSH_HOME`）。 */
  readonly what: string;
  /** 为什么不行，以及正面该怎么做。 */
  readonly why: string;
}

/**
 * 直接决定「dsh 的 home / 家目录」的函数名：出现一次，这个包就自己决定了一次数据根。
 */
const HOME_CALLS: ReadonlySet<string> = new Set(["dshHomePath", "resolveDshHome", "homedir"]);

/**
 * 允许清单：路径 → 这个文件为什么可以读。
 *
 * **只收「读点本身就是职责」的文件**，不收「改起来麻烦」的文件：加一项就等于承认这个包自己决定了一次
 * 数据根。加之前先答一句：这个值能不能由装配面 `configure(...)` 传进来？能就别加。
 * 每条都要在代码里指得到（`packages/dsh-bundle/AGENTS.md` 红线③）；清单里没命中的条目会被报出来。
 */
export const DEPLOY_READ_ALLOW: ReadonlyMap<string, string> = new Map([
  [
    "packages/dsh-bundle/better-session/src/dsh-bundle.ts",
    "dsh 形态的 profile 里没有部署参数装配面：`AppEnv` 的 dataDir / profileDir 由这条 bundle 用 dsh 自己的 home 给（`packages/dsh-bundle/AGENTS.md` 红线③授权的唯一读点）",
  ],
  [
    "packages/dsh-bundle/dsh-session-mode-profile/src/dsh-bundle.ts",
    "同上：dsh 形态由 bundle 层那一处读 home（`packages/dsh-bundle/AGENTS.md` 红线③）",
  ],
  [
    "packages/dsh-bundle/dsh-configurable-sandbox-profile/src/dsh-bundle.ts",
    "同上：dsh 形态由 bundle 层那一处读 home（`packages/dsh-bundle/AGENTS.md` 红线③）",
  ],
]);

/** 判据范围的目录前缀（相对仓库根）。 */
export const DEPLOY_SCOPES: readonly string[] = [
  "packages/agent/",
  "packages/agent-ex/",
  "packages/dsh-bundle/",
];

/** 不进扫描的目录名（产物）。 */
const SKIP_DIRS: ReadonlySet<string> = new Set(["node_modules", "dist", "lib", "target", ".tmp"]);

/** 源码后缀。 */
const SOURCE = /\.(?:ts|tsx|mts)$/u;

/** 测试路径：用例造临时数据根是正当的，不算包内读部署值。 */
export function isDeployTestPath(path: string): boolean {
  return path.split("/").includes("__tests__") || /\.spec\.[^./]+$/u.test(path);
}

/**
 * 这条判据该不该看这个文件：范围之内、是源码、不是产物、不是测试。
 * @param path - 仓库相对路径（`/` 分隔）。
 */
export function isDeployCheckedPath(path: string): boolean {
  if (!SOURCE.test(path)) return false;
  if (!DEPLOY_SCOPES.some((scope) => path.startsWith(scope))) return false;
  if (path.split("/").some((part) => SKIP_DIRS.has(part))) return false;
  return !isDeployTestPath(path);
}

/** 违规文案的正面部分：怎么改。 */
const ADVICE =
  "包内不决定数据根：从 `inject(AppEnv).values.dataDir` 取（或由装配面 `configure(...)` 传进来）；" +
  "测试用临时数据根，不设 `DSH_HOME` 绕过去。若这个读点本身就是职责，把它加进 `deploy-values.ts` 的" +
  "`DEPLOY_READ_ALLOW` 并写出理由。";

/**
 * 某个偏移所在的行号（1-based）。
 * @param text - 文件全文。
 * @param offset - 节点起点。
 */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) line += 1;
  }
  return line;
}

/** 节点上的名字（标识符的 `name` 或字面量的 `value`）。 */
function nameOfNode(node: unknown): string | undefined {
  return stringOf(node, "name") ?? stringOf(node, "value");
}

/**
 * AST 里认出来的 home 读点。
 * @param text - 文件全文（算行号用）。
 * @param program - oxc 的 program 节点。
 * @returns 命中（行号 + 写法）。
 */
export function homeReadsOf(text: string, program: AstNode): { line: number; what: string }[] {
  const out: { line: number; what: string }[] = [];
  /** 本地名 → 原名：`import { homedir as home }` 之后，`home()` 也是同一个读点。 */
  const aliases = new Map<string, string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!isNodeLike(node)) return;
    const typed = node;
    const push = (what: string): void => {
      out.push({ line: lineAt(text, startOf(typed)), what });
    };
    if (propertyOf(typed, "type") === "ImportDeclaration") {
      for (const specifier of nodesOf(propertyOf(typed, "specifiers"))) {
        const imported = nameOfNode(specifier["imported"]);
        const local = nameOfNode(specifier["local"]);
        if (imported === undefined || local === undefined || !HOME_CALLS.has(imported)) continue;
        // 只记别名，不把 import 行本身当违规：读点是**调用**，一行 import 没有调用时并不读任何部署值
        // （`home-paths.ts` 那种纯转出口就是这种形状）。
        aliases.set(local, imported);
      }
    }
    if (propertyOf(typed, "type") === "CallExpression") {
      const callee = propertyOf(typed, "callee");
      const local = nameOfNode(callee);
      const resolved = local === undefined ? undefined : (aliases.get(local) ?? local);
      if (resolved !== undefined && HOME_CALLS.has(resolved)) push(resolved + "()");
      // `process.homedir()` 与 `homedir()` 是同一件事。
      if (
        propertyOf(callee, "type") === "MemberExpression" &&
        nameOfNode(propertyOf(callee, "object")) === "process"
      ) {
        if (nameOfNode(propertyOf(callee, "property")) === "homedir") push("process.homedir()");
      }
    }
    // `process.env.DSH_HOME` / `process.env["DSH_HOME"]`：按名字取 home 的第二种写法。
    if (propertyOf(typed, "type") === "MemberExpression") {
      const object = propertyOf(typed, "object");
      const property = nameOfNode(propertyOf(typed, "property"));
      if (
        propertyOf(object, "type") === "MemberExpression" &&
        nameOfNode(propertyOf(object, "object")) === "process" &&
        nameOfNode(propertyOf(object, "property")) === "env" &&
        property === "DSH_HOME"
      ) {
        push("process.env.DSH_HOME");
      }
    }
    if (propertyOf(typed, "type") === "Literal" && propertyOf(typed, "value") === "DSH_HOME") {
      push("字面量 DSH_HOME");
    }
    for (const [key, value] of Object.entries(typed)) {
      if (key === "type" || key === "parent" || key === "start" || key === "end") continue;
      visit(value);
    }
  };
  visit(program);
  return out;
}

/**
 * 判一个文件。允许清单里的文件不产出违规（它们的理由在清单里），但要参与「清单有没有过期」的核对。
 * @param path - 仓库相对路径。
 * @param text - 全文。
 * @returns 违规（空 = 绿）。
 */
export async function checkDeployFile(path: string, text: string): Promise<DeployViolation[]> {
  if (DEPLOY_READ_ALLOW.has(path)) return [];
  const program = astNodeOf((await parse(path, text)).program, `解析 ${path}`);
  return homeReadsOf(text, program).map((read) => ({
    file: path,
    line: read.line,
    what: read.what,
    why: ADVICE,
  }));
}

/** 一次全仓扫描的结果。 */
export interface DeployScan {
  /** 判了多少个文件（扫空 = 绿是假绿，报告里要说出来）。 */
  readonly files: number;
  readonly violations: readonly DeployViolation[];
  /** 允许清单里已经不再命中的条目（清单过期 = 那一项该删，不然它在替不存在的豁免背书）。 */
  readonly staleAllows: readonly string[];
}

/**
 * 递归列要判的文件（相对仓库根、`/` 分隔、排好序）。
 * @param root - 仓库根（绝对路径）。
 */
export async function deployFilesOf(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const next = prefix === "" ? entry.name : prefix + "/" + entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(join(dir, entry.name), next);
      } else if (isDeployCheckedPath(next)) out.push(next);
    }
  };
  for (const scope of DEPLOY_SCOPES) {
    const relativeScope = scope.replace(/\/$/u, "");
    const dir = join(root, relativeScope);
    if (
      !(await stat(dir).then(
        (info) => info.isDirectory(),
        () => false,
      ))
    )
      continue;
    await walk(dir, relativeScope);
  }
  return out.sort();
}

/**
 * 扫一个仓库。
 * @param root - 仓库根的绝对路径。
 * @returns 份数、违规与过期允许项。
 */
export async function scanDeployValues(root: string): Promise<DeployScan> {
  const files = await deployFilesOf(root);
  const violations: DeployViolation[] = [];
  for (const file of files) {
    const text = await readFile(join(root, file), "utf8");
    violations.push(...(await checkDeployFile(file, text)));
  }
  const hit = new Set([...files, ...violations.map((violation) => violation.file)]);
  const staleAllows = [...DEPLOY_READ_ALLOW.keys()].filter((path) => !hit.has(path));
  return { files: files.length, violations, staleAllows };
}

/**
 * 一条违规的报告文本：位置 + 命中写法 + 为什么不行。
 * @param violation - 违规。
 */
export function formatDeployViolation(violation: DeployViolation): string {
  return [
    violation.file + ":" + String(violation.line) + "  " + violation.what,
    "    问题 | " + violation.why,
  ].join("\n");
}
