// **端点认领差集**的纯逻辑：谁需要哪个组 / 谁认领哪个组 / 哪些行真的装上了 → 差集。
//
// 判据一句话：客户端会调的每个 remote 组，宿主侧都必须有一个**认领者**，且该认领者所在的行
// 必须出现在应用的装配清单里。组名级判据只抓「整个组没认领」（浏览器侧 404 的形态）；
// 「组在但某方法没实现」由各包的闭环判据守。
//
// 这个文件只做**语法层**的事（解析事实、算差集），不读文件系统：扫描在 `package-audit.ts`（逐包）
// 与 `summarize.ts`（根上 + 应用清单）里，规则与豁免在 `rules.ts` 里。
import { parse } from "oxc-parser";

/**
 * 认领者的五种形态。
 *
 * - `handler`：行在**自己的 `onInit`** 里调 `registerRemoteGroup(handlers, this)`（自注册）；
 * - `entryService`：装配清单装了「remote 组装载入口」（`provideRemoteGroups()`）——那之后注册发生在
 *   入口服务的 `onInit` 内部，各宿主行自己不再有 `registerRemoteGroup` 调用点。这一条把
 *   **带 `@RemoteGroup` 的宿主类**按它自己的行身份记成认领（装在不在仍由它那一行判）；
 * - `descriptor`：装配清单里交出去装的上游 descriptor；
 * - `route`：`webServer.register({ path })` 那条路由（`/api/<组>`）；
 * - `mount`：我们的一行**挂载了上游插件的类**（`extends fromCordis(上游类)`）——那些 `@Remote` 方法
 *   由上游类自带，源码里没有 `registerRemoteGroup` 行，但认领是真的（组名从上游包声明的 namespace 解析）。
 */
export type ClaimKind = "handler" | "entryService" | "descriptor" | "route" | "mount";

/** 一条认领事实。 */
export interface RemoteClaim {
  readonly kind: ClaimKind;
  /** 组名；`descriptor` 这一种留空（组名由它指向的上游模块决定，汇总器解析）。 */
  readonly group: string;
  /** 认领它的那一行的身份：`class:<类名>` 或 `spec:<模块说明符>`（`without(...)` 按同一个串剔除）。 */
  readonly row: string;
  readonly file: string;
}

/** 一条需求事实（浏览器半会调这个组）。 */
export interface RemoteDemand {
  /** 组名，或 `spec:<模块说明符>`（指向上游 上游 remote 出口，组名由汇总器解析）。 */
  readonly group: string;
  readonly file: string;
}

/** provide 清单（`provide([...])` 的产物）：名字 → 它列出的行。 */
export interface ProvideList {
  readonly provide: string;
  readonly rows: readonly string[];
}

/** `without(...)` 造成的剔除。 */
export interface ProvideRemoval {
  readonly from: string;
  readonly row: string;
}

/** provide 调用边（`from` 里调了 `to`）。 */
export interface ProvideEdge {
  readonly from: string;
  readonly to: string;
}

/** 一个类在组名继承链上的一条记录（同包跨文件、跨包都要靠它解析）。 */
export interface RemoteClassFact {
  readonly name: string;
  /** 这一处**自己**写的组名（`@RemoteGroup({ name })`）；裸 `@RemoteGroup()` 与契约基类为空串。 */
  readonly group: string;
  readonly base: string;
  /**
   * 这个类**自己**标了 `@RemoteGroup` 吗（含裸 `()` 形态）。
   *
   * 它是「宿主行」与「契约基类 / 纯适配行」的分界：前者由装载入口统一注册（认领形态 `entryService`），
   * 后者的执行面归上游自己的 SRC 标记，入口服务不碰。
   */
  readonly own: boolean;
}


// ---------------------------------------------------------------------------------------------------
// 跨包转出链：把一个**本地名**追到它最终的上游说明符。
//
// 认领的实参常常不是内联的 `import("…")`，而是一个常量（`SESSION_CONTROLLER_REMOTE`）或一个类
// （`SessionControllerPlugin`），它们经一到几跳**转出**才到上游产物：
//
//   `@morlay/dsh-conversation` 的 `session.endpoint.ts`
//     → `./session-controller.remote.ts`（同包相对）
//   `@morlay/dsh-conversation` 的 `session-controller.remote.ts`
//     → `@morlay/dsh-session/endpoint`（跨包，走 `package.json` 的 `exports`）
//   `@morlay/dsh-session` 的 `src/endpoint/session-controller.remote.ts`
//     → `@deepseek-ai/dsh-api-session-controller/remote`（上游，链的终点）
//
// 断在任何一跳，认领都会在差集里显示成「有行但没装上」——而它是好的。所以这里把「追链」做成**纯函数**：
// 输入是各包的 `exports` 映射与转出事实，输出是上游说明符（或 `undefined`）。
// ---------------------------------------------------------------------------------------------------

/** 一个包的 `exports` 里指向源码的那一档（`./server` → `src/server/index.ts`）。 */
export interface UpstreamEntry {
  /** 包名（`@morlay/dsh-session`）。 */
  readonly pkg: string;
  /** 子路径（`./server`；包根是 `.`）。 */
  readonly subpath: string;
  /** 包内相对文件。 */
  readonly file: string;
}

/** 一条转出事实：某个文件把 `exported` 这个名字转出成 `spec` 里的 `local`。 */
export interface UpstreamReexport {
  /** 声明转出的包名。 */
  readonly pkg: string;
  /** 声明转出的包内相对文件。 */
  readonly file: string;
  /** 对外名。 */
  readonly exported: string;
  /** 来源模块里的名字（`export { A as B }` 的 `A`；`export { default as B }` 的 `default`）。 */
  readonly local: string;
  /** 来源说明符（相对或包说明符）。 */
  readonly spec: string;
}

/** 追链的索引：包说明符 → 入口文件、包内 `文件#对外名` → 转出。 */
export interface UpstreamIndex {
  /** `<包名>/<子路径>` 或 `<包名>` → 入口文件。 */
  readonly entryFileOf: ReadonlyMap<string, string>;
  /** `<包名>` → 包名（最长前缀匹配用）。 */
  readonly packages: readonly string[];
  /** `<包名>:<文件>#<对外名>` → 转出。 */
  readonly reexportOf: ReadonlyMap<string, UpstreamReexport>;
}

/**
 * 建追链索引。
 * @param input - 各包的出口映射与全部转出事实。
 * @returns 索引。
 */
export function buildUpstreamIndex(input: {
  readonly entries: readonly UpstreamEntry[];
  readonly reexports: readonly UpstreamReexport[];
}): UpstreamIndex {
  const entryFileOf = new Map<string, string>();
  for (const entry of input.entries) {
    const key =
      entry.subpath === "." || entry.subpath === "" ? entry.pkg : entry.pkg + "/" + entry.subpath.slice(2);
    entryFileOf.set(key, entry.file);
  }
  const reexportOf = new Map<string, UpstreamReexport>();
  for (const reexport of input.reexports) {
    reexportOf.set(reexport.pkg + ":" + reexport.file + "#" + reexport.exported, reexport);
  }
  return {
    entryFileOf,
    packages: [...new Set(input.entries.map((entry) => entry.pkg))],
    reexportOf,
  };
}

/** 追链的起点。 */
export interface UpstreamRef {
  /** 起点所在的包。 */
  readonly pkg: string;
  /** 起点所在的包内相对文件。 */
  readonly file: string;
  /** 本地名。 */
  readonly local: string;
  /** 它来自哪个说明符（相对 `./x.ts` 或包说明符 `@morlay/…`）。 */
  readonly specifier: string;
}

/** 追链的最大跳数：环与超长链都走不出来，界内追不到就当追不到。 */
const UPSTREAM_CHAIN_HOPS = 12;

/**
 * 一个说明符指向哪个包与包内文件。
 * @param specifier - 说明符。
 * @param from - 相对的起点（相对说明符用它解析）。
 * @param index - 追链索引。
 * @returns 目标；解析不出来时 `undefined`。
 */
function resolveSpecifier(
  specifier: string,
  from: { readonly pkg: string; readonly file: string },
  index: UpstreamIndex,
): { readonly pkg: string; readonly file: string } | undefined {
  if (specifier.startsWith(".")) {
    return { pkg: from.pkg, file: joinPosix(dirOf(from.file), specifier) };
  }
  const entry = index.entryFileOf.get(specifier);
  if (entry === undefined) return undefined;
  // 包名取**最长命中**的出口键：`@morlay/dsh-session/endpoint` 与 `@morlay/dsh-session` 都能命中时，
  // 后者才是它的包（前者的 `/endpoint` 是子路径）。
  let pkg = "";
  for (const candidate of index.packages) {
    if (specifier !== candidate && !specifier.startsWith(candidate + "/")) continue;
    if (candidate.length > pkg.length) pkg = candidate;
  }
  return pkg === "" ? undefined : { pkg, file: entry };
}

/**
 * 路径目录（POSIX：本仓源码路径只有 `/`）。
 * @param path - 文件路径。
 * @returns 目录。
 */
function dirOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at === -1 ? "." : path.slice(0, at);
}

/**
 * 拼接并规范化 POSIX 路径（处理 `./` 与 `../`）。
 * @param base - 起点目录。
 * @param relative - 相对路径。
 * @returns 规范化后的路径。
 */
function joinPosix(base: string, relative: string): string {
  const parts = (base + "/" + relative).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/**
 * 把一起点（`本地名` + 它来自的说明符）追到最终的上游说明符。
 *
 * 追到 `@deepseek-ai/…` 就停在那里（那是链的终点，组名由上游产物声明）。
 * @param ref - 起点。
 * @param index - 追链索引。
 * @returns 上游说明符；链断在界内时 `undefined`（**不猜**）。
 */
export function resolveUpstreamSpecifier(
  ref: UpstreamRef,
  index: UpstreamIndex,
): string | undefined {
  let current: { pkg: string; file: string; local: string } | undefined = {
    pkg: ref.pkg,
    file: ref.file,
    local: ref.local,
  };
  let specifier = ref.specifier;
  for (let hop = 0; hop < UPSTREAM_CHAIN_HOPS; hop += 1) {
    if (specifier.startsWith("@deepseek-ai/")) return specifier;
    if (current === undefined) return undefined;
    const target = resolveSpecifier(specifier, current, index);
    if (target === undefined) return undefined;
    const reexport = index.reexportOf.get(target.pkg + ":" + target.file + "#" + current.local);
    if (reexport === undefined) return undefined;
    current = { pkg: target.pkg, file: target.file, local: reexport.local };
    specifier = reexport.spec;
  }
  return undefined;
}
/** 一个包的 remote 事实（`package-audit.ts` 逐包产出）。 */
export interface RemoteFacts {
  readonly claims: readonly RemoteClaim[];
  readonly demands: readonly RemoteDemand[];
  readonly edges: readonly ProvideEdge[];
  readonly lists: readonly ProvideList[];
  readonly removals: readonly ProvideRemoval[];
  /** 类表（组名继承链的原料：`@RemoteGroup()` 无名的行要沿基类找组名）。 */
  readonly classes: readonly RemoteClassFact[];
  /**
   * 认领只解析到**本地名**的那些（本地常量经我们的包再转出才到上游产物）。
   *
   * 汇总器用**全仓转出表**追到终点后补成 `mount` 认领；追不到就进 `unknown`——**不能当通过**。
   */
  readonly pendingMounts: readonly {
    /** 本地名（常量或类）。 */
    readonly local: string;
    /** 它从哪个说明符导入（相对 `./x.ts` 或包说明符）。 */
    readonly specifier: string;
    readonly row: string;
    readonly file: string;
  }[];
  /** 解析不出来的东西：**不能当通过**（汇总器单独打印）。 */
  readonly unknown: readonly string[];
}

/** AST 节点（ESTree 形态，只读用到的字段）。 */
import { propertyOf } from "../shape.ts";

interface Node {
  readonly type: string;
  readonly [key: string]: unknown;
}

/**
 * 判据：值是不是 AST 节点（带字符串 `type`）。
 * @param value - 任意值。
 * @returns 是不是节点。
 */
function isNodeLike(value: unknown): value is Node {
  return (
    typeof value === "object" && value !== null && typeof Reflect.get(value, "type") === "string"
  );
}
/** 遍历上下文：当前类名与当前 provide/辅助函数名。 */
interface WalkContext {
  readonly cls: string;
  readonly provider: string;
}

const EMPTY_CONTEXT: WalkContext = { cls: "", provider: "" };

/**
 * 深度遍历（带上下文）。
 * @param node 任意节点。
 * @param visit 命中回调。
 * @param context 进入时的上下文。
 */
function walk(
  node: unknown,
  visit: (node: Node, context: WalkContext) => void,
  context: WalkContext = EMPTY_CONTEXT,
): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit, context);
    return;
  }
  if (!isNodeLike(node)) return;
  visit(node, context);
  const next = contextOf(node, context);
  for (const [key, value] of Object.entries(node)) {
    if (key === "type" || key === "parent") continue;
    walk(value, visit, next);
  }
}

/**
 * 子节点上下文：类声明换 `cls`；清单声明/函数换 `provider`。
 * @param node 当前节点。
 * @param context 父上下文。
 * @returns 子上下文。
 */
function contextOf(node: Node, context: WalkContext): WalkContext {
  if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
    return { cls: nameOf(node["id"]), provider: context.provider };
  }
  if (propertyOf(node, "type") === "FunctionDeclaration") {
    const name = nameOf(propertyOf(node, "id"));
    return { cls: "", provider: name === "" ? context.provider : name };
  }
  if (propertyOf(node, "type") === "VariableDeclarator") {
    const id = nameOf(propertyOf(node, "id"));
    const init = propertyOf(node, "init");
    const initType = propertyOf(init, "type");
    const isFunction = initType === "ArrowFunctionExpression" || initType === "FunctionExpression";
    const isProvide =
      initType === "CallExpression" && isNodeLike(init) && calleeName(init) === "provide";
    return { cls: "", provider: (isFunction || isProvide) && id !== "" ? id : context.provider };
  }
  return context;
}

/**
 * 标识符名。
 * @param node 节点。
 * @returns 名字；不是标识符为空串。
 */
function nameOf(node: unknown): string {
  if (propertyOf(node, "type") !== "Identifier") return "";
  const name = propertyOf(node, "name");
  return typeof name === "string" ? name : "";
}

/**
 * 字符串字面量值。
 * @param node 节点。
 * @returns 值；不是字面量时为空串。
 */
function stringOf(node: unknown): string {
  const value = propertyOf(node, "value");
  return typeof value === "string" ? value : "";
}

/**
 * 被调名：`f(...)` → `f`，`a.f(...)` → `f`。
 * @param node 调用表达式。
 * @returns 名字；认不出来为空串。
 */
function calleeName(node: Node): string {
  if (propertyOf(node, "type") !== "CallExpression") return "";
  const callee = propertyOf(node, "callee");
  if (!isNodeLike(callee)) return "";
  if (propertyOf(callee, "type") === "Identifier") return nameOf(callee);
  if (propertyOf(callee, "type") === "MemberExpression")
    return nameOf(propertyOf(callee, "property"));
  return "";
}

/**
 * 实参列表。
 * @param node 调用表达式。
 * @returns 实参。
 */
function argsOf(node: Node): readonly unknown[] {
  const args = propertyOf(node, "arguments");
  return Array.isArray(args) ? args : [];
}

/**
 * 取一串 AST 节点（不是数组或元素不是节点时给空数组）。
 * @param value - 读到的值。
 * @returns 节点数组。
 */
function nodesOf(value: unknown): readonly Node[] {
  return Array.isArray(value) ? value.filter(isNodeLike) : [];
}
/**
 * 这个装饰器列表里有没有 `@RemoteGroup`（裸 `()` 也算）。
 * @param decorators 装饰器列表。
 * @returns 有则为 `true`。
 */
function hasRemoteGroupDecorator(decorators: unknown): boolean {
  for (const decorator of nodesOf(decorators)) {
    const expression = propertyOf(decorator, "expression");
    if (isNodeLike(expression) && calleeName(expression) === "RemoteGroup") return true;
  }
  return false;
}

/**
 * `@RemoteGroup` 装饰器上的组名。
 * @param decorators 装饰器列表。
 * @returns 组名；`@RemoteGroup()` 无名时为空串（组名走基类）。
 */
function groupOfDecorators(decorators: unknown): string {
  for (const decorator of nodesOf(decorators)) {
    const expression = propertyOf(decorator, "expression");
    if (!isNodeLike(expression) || calleeName(expression) !== "RemoteGroup") continue;
    const options = argsOf(expression)[0];
    for (const property of nodesOf(propertyOf(options, "properties"))) {
      if (nameOf(propertyOf(property, "key")) !== "name") continue;
      return stringOf(propertyOf(property, "value"));
    }
  }
  return "";
}

/**
 * 这个 `register(...)` 是不是 `typert.remotes.register(<上游 REMOTE>)`。
 *
 * 判据看调用接收者：`<…>.remotes.register` 与 `.typert.register` 两种写法都出现过
 * （契约 `Typert` 上是 `register`，运行期是 `typert.remotes.register`）。
 * @param node - 调用表达式。
 * @returns 是则为 `true`。
 */
function isTypertRemotesRegister(node: Node): boolean {
  const callee = propertyOf(node, "callee");
  if (!isNodeLike(callee) || propertyOf(callee, "type") !== "MemberExpression") return false;
  const receiver = propertyOf(callee, "object");
  if (!isNodeLike(receiver) || propertyOf(receiver, "type") !== "MemberExpression") return false;
  return nameOf(propertyOf(receiver, "property")) === "remotes";
}

/**
 * `registerRemoteGroup(handlers, X)` 是不是**自注册**（`X` 是 `this`）。
 *
 * 两种形态的区别是语义的，不是写法的：第二实参 `this` = 这一行就是组宿主；其它表达式 =
 * 有人替它注册（统一入口 `RemoteGroupsDefault` 按收集到的实例逐个注册，见 `entryService` 那一种）。
 * @param args - 调用的实参。
 * @returns 第二实参是 `this` 时为 `true`。
 */
function isSelfRegistration(args: readonly unknown[]): boolean {
  const target = args[1];
  return propertyOf(target, "type") === "ThisExpression";
}

/**
 * 从一段子树里找 `import("…")` 的说明符。
 * @param node 子树根。
 * @returns 说明符；找不到为空串。
 */
function specifierIn(node: Node): string {
  let found = "";
  walk(node, (candidate) => {
    if (found !== "" || candidate.type !== "ImportExpression") return;
    found = stringOf(candidate["source"]);
  });
  return found;
}

/**
 * 取一串「可能是节点」的元素（`ArrayExpression.elements` 可以有洞）。
 * @param value - 读到的值。
 * @returns 节点数组。
 */
function elementsOf(value: unknown): readonly Node[] {
  return Array.isArray(value) ? value.filter(isNodeLike) : [];
}
/**
 * 一个清单元素的行身份：类标识符、`configure(类, …)`、`remoteDescriptor(() => import(…))`。
 * @param element 元素。
 * @returns `class:` / `spec:` 前缀的行身份；认不出来为空串。
 */
export function rowOfElement(element: unknown): string {
  if (!isNodeLike(element)) return "";
  const node = element;
  if (propertyOf(node, "type") === "Identifier") return "class:" + nameOf(node);
  if (propertyOf(node, "type") !== "CallExpression") return "";
  const name = calleeName(node);
  if (name === "configure") return rowOfElement(argsOf(node)[0]);
  if (name === "remoteDescriptor") {
    const spec = specifierIn(node);
    return spec === "" ? "" : "spec:" + spec;
  }
  return "";
}

/**
 * 本文件里**返回数组的局部函数**（`const providers = () => [$Row, …]` / `function providers() { return […] }`）。
 *
 * `provide(providers())` 把清单的行写在那个函数里，实参只有一个调用表达式——不解析它，这一整份清单的行
 * 都看不见（认领就成了「有行但没装上」）。
 * @param program 程序节点。
 * @returns 函数名 → 行身份。
 */
function localListRowsOf(program: unknown): Map<string, string[]> {
  const table = new Map<string, string[]>();
  walk(program, (node) => {
    if (node.type !== "VariableDeclarator" && node.type !== "FunctionDeclaration") return;
    const name = nameOf(node["id"]);
    if (name === "") return;
    const body =
      node.type === "FunctionDeclaration" ? propertyOf(node, "body") : propertyOf(node, "init");
    const array = returnedArrayOf(body);
    if (array === undefined) return;
    const rows: string[] = [];
    for (const element of elementsOf(propertyOf(array, "elements"))) {
      if (propertyOf(element, "type") === "SpreadElement") continue;
      const row = rowOfElement(element);
      if (row !== "") rows.push(row);
    }
    table.set(name, rows);
  });
  return table;
}

/**
 * 函数体里那个数组字面量（箭头函数的表达式体直接是数组；块体取第一个 `return`）。
 * @param node 函数体或初始化表达式。
 * @returns 数组节点；找不到时 `undefined`。
 */
function returnedArrayOf(node: unknown): unknown {
  if (!isNodeLike(node)) return undefined;
  if (node.type === "ArrayExpression") return node;
  // 函数节点：表达式体（`() => […]`）直接是数组，块体找第一个 `return […]`。
  const body = propertyOf(node, "body");
  if (propertyOf(body, "type") === "ArrayExpression") return body;
  let found: unknown = undefined;
  walk(body, (candidate) => {
    if (found !== undefined || candidate.type !== "ReturnStatement") return;
    const argument = candidate["argument"];
    if (propertyOf(argument, "type") === "ArrayExpression") found = argument;
  });
  return found;
}

/**
 * 路由路径 → 组名：`/api/<名>` → `<名>`；`/<前缀>/…` → `<前缀>`。
 * @param path 路由路径。
 * @returns 组名；形状不认识时为空串。
 */
export function routeGroupOf(path: string): string {
  const segments = path.split("/").filter((segment) => segment !== "");
  const head = segments[0];
  if (head === undefined) return "";
  return head === "api" ? (segments[1] ?? "") : head;
}

/**
 * 解析一个文件的 remote 事实。
 * @param file 文件路径（报告用；判定「浏览器半」按它）。
 * @param source 源码。
 * @param sharedClasses 同包共享的类表：`@RemoteGroup()` 无名的那批行，组名在**另一个文件**的契约类上。
 * @param upstreamSpecOf 本文件的**本地名 → 上游说明符**（`fromCordis(上游类)` 的认领要顺着它找到上游包）。
 *   只覆盖从 `@deepseek-ai/*` **直接导入**的名字——经我们自己的包转出的还没解析，交给汇总器追链。
 * @param importedFromOf 本文件的**本地名 → 导入/转出来源说明符**（`pendingMounts` 记来源用，
 *   汇总器拿着它 + 全仓索引把链追到上游产物）。
 * @returns 事实。
 */
export async function remoteFactsOf(
  file: string,
  source: string,
  sharedClasses: Map<string, { group: string; base: string; own: boolean }> = new Map(),
  upstreamSpecOf: (local: string) => string | undefined = () => undefined,
  importedFromOf: (local: string) => string | undefined = () => undefined,
): Promise<RemoteFacts> {
  const { program } = await parse(file, source);
  const claims: RemoteClaim[] = [];
  const demands: RemoteDemand[] = [];
  const edges: ProvideEdge[] = [];
  const lists: ProvideList[] = [];
  const removals: ProvideRemoval[] = [];
  const unknown: string[] = [];
  /** 挂载认领但只拿到本地名（上游说明符要跨包转出表才追得到）。 */
  const pendingMounts: { local: string; specifier: string; row: string; file: string }[] = [];
  const classes = sharedClasses;
  const handlerRows = new Set<string>();
  const normalized = file.split("\\").join("/");
  // 传进来的是**包内相对路径**（`src/…`）：两种分隔符都归一成 `/`，前缀不带前导斜杠。
  const inUiFace = normalized.includes("src/ui/");
  const inEndpointFace = normalized.includes("src/endpoint/");
  // 本文件的**局部清单函数**：`provide(providers())` 这种写法里，行写在那个函数返回的数组里。
  const localRows = localListRowsOf(program);

  walk(program, (node, context) => {
    if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
      const name = nameOf(node["id"]);
      if (name !== "") {
        classes.set(name, {
          group: groupOfDecorators(node["decorators"]),
          base: baseNameOf(node["superClass"]),
          own: hasRemoteGroupDecorator(node["decorators"]),
        });
        // 这一行**挂载了上游插件的类**：`extends fromCordis(上游类)`（或 `extends 上游类`）。上游类上的
        // `@Remote` 方法在源码里没有 `registerRemoteGroup` 行，静态只有这条 `mount` 认领能表达它；
        // 组名由汇总器从上游包声明的 namespace 解析（`spec:` 那一支）。
        const locals = mountedLocalsOf(node["superClass"]);
        const spec = locals
          .map((local) => upstreamSpecOf(local))
          .find((candidate) => candidate !== undefined);
        if (spec !== undefined) {
          claims.push({
            kind: "mount",
            group: "spec:" + spec,
            row: "class:" + name,
            file: normalized,
          });
        } else {
          // 父类实参不来自 `@deepseek-ai/*`（经我们自己的包转出）：**每个**候选各记一条待追。
          // 不 break：`fromCordis(契约, 上游类)` 的两个实参里，契约那个也能追（它是本仓的类），
          // 谁最终追到上游就由谁产生认领——多记的那些追不到，汇总器会把它们一句句报出来（不能当通过），
          // 所以这里只记**看起来可能通向上游**的：来源是我们自己的包（`@morlay/`）。
          for (const local of locals) {
            const from = importedFromOf(local);
            if (from === undefined || !from.startsWith("@morlay/")) continue;
            pendingMounts.push({ local, specifier: from, row: "class:" + name, file: normalized });
          }
        }
      }
      return;
    }
    if (node.type === "ImportDeclaration") {
      const spec = stringOf(node["source"]);
      if (inUiFace && spec.startsWith("@deepseek-ai/") && spec.endsWith("/remote")) {
        demands.push({ group: "spec:" + spec, file: normalized });
      }
      return;
    }
    if (node.type !== "CallExpression") return;
    const name = calleeName(node);
    if (name === "register" && isTypertRemotesRegister(node)) {
      // `ctx.typert.remotes.register(<上游 REMOTE>)`：宿主行**显式**把上游那份调用描述登记进
      // typert 注册表（`MuxServer` 靠它判流式载具）。这也是认领——而且它比「挂载了上游类」更直接：
      // 被登记的那份产物自己声明了 namespace。
      // 实参常是本地常量（`SESSION_CONTROLLER_REMOTE` 这类，来自 `./<组>.remote.ts`）：
      // 先试内联的 `import("…")`，再把它当本地名交给 `upstreamSpecOf` 追到上游包。
      const inlined = specifierIn(node);
      const local = nameOf(argsOf(node)[0]);
      const spec = inlined !== "" ? inlined : local === "" ? "" : upstreamSpecOf(local);
      if (spec !== undefined && spec !== "") {
        claims.push({
          kind: "mount",
          group: "spec:" + spec,
          row: context.cls === "" ? "" : "class:" + context.cls,
          file: normalized,
        });
      } else if (local !== "") {
        // 本地名经我们自己的包再转出才到上游产物：先把名字记下，汇总器用**全仓转出表**追到终点。
        // 不记就是「有行但没装上」这种指错地方的红。
        const importedFrom = importedFromOf(local);
        // 来源说不清就不记（记一条追不到的只会变成噪声）；有来源才交给汇总器追。
        if (importedFrom !== undefined) {
          pendingMounts.push({
            local,
            specifier: importedFrom,
            row: context.cls === "" ? "" : "class:" + context.cls,
            file: normalized,
          });
        }
      }
      return;
    }
    if (name === "registerRemoteGroup") {
      // **只认「自己注册自己」**：第二实参是 `this` 才说明这一行就是组宿主。统一入口
      // （`RemoteGroupsDefault` 里 `registerRemoteGroup(handlers, instance)`）替别人注册——
      // 那里的 `context.cls` 是入口服务本身，不是任何一组，记成 handler 只会得到「组名解析不出」。
      if (context.cls !== "" && isSelfRegistration(argsOf(node))) handlerRows.add(context.cls);
      return;
    }
    if (name === "without") {
      const row = rowOfElement(argsOf(node)[0]);
      if (row !== "" && context.provider !== "") removals.push({ from: context.provider, row });
      return;
    }
    if (name === "register") {
      const target = propertyOf(node, "callee");
      const carrier = JSON.stringify(propertyOf(target, "object") ?? {});
      if (!/webServer|WebServer|fetch/u.test(carrier)) return;
      const route = argsOf(node)[0];
      if (propertyOf(route, "type") !== "ObjectExpression") return;
      let path = "";
      for (const property of nodesOf(propertyOf(route, "properties"))) {
        if (nameOf(propertyOf(property, "key")) === "path") {
          path = stringOf(propertyOf(property, "value"));
        }
      }
      const group = routeGroupOf(path);
      if (group === "") return;
      claims.push({
        kind: "route",
        group,
        row: context.cls === "" ? "" : "class:" + context.cls,
        file: normalized,
      });
      return;
    }
    if (name === "provide") {
      const listName = context.provider;
      const array = argsOf(node)[0];
      // `provide(providers())`：行不在实参里，在那个局部函数的返回数组里（`localListRowsOf` 已经收好）。
      if (isNodeLike(array) && propertyOf(array, "type") === "CallExpression") {
        const rows = localRows.get(calleeName(array));
        if (rows !== undefined && listName !== "") lists.push({ provide: listName, rows });
        return;
      }
      const rows: string[] = [];
      for (const element of elementsOf(propertyOf(array, "elements"))) {
        const elementNode = element;
        if (propertyOf(elementNode, "type") === "SpreadElement") {
          const inner = propertyOf(elementNode, "argument");
          if (
            isNodeLike(inner) &&
            propertyOf(inner, "type") === "CallExpression" &&
            listName !== ""
          ) {
            edges.push({ from: listName, to: calleeName(inner) });
          }
          continue;
        }
        const row = rowOfElement(elementNode);
        if (row !== "") rows.push(row);
      }
      if (listName !== "") lists.push({ provide: listName, rows });
      return;
    }
    if (context.provider !== "" && name.startsWith("provide")) {
      edges.push({ from: context.provider, to: name });
    }
  });

  for (const row of handlerRows) {
    // 组名可能写在**另一个文件/另一个包**的契约类上：这里解析不出来时留空，由汇总器按合并类表再解析。
    claims.push({
      kind: "handler",
      group: resolveGroup(row, classes),
      row: "class:" + row,
      file: normalized,
    });
  }
  for (const list of lists) {
    for (const row of list.rows) {
      if (!row.startsWith("spec:")) continue;
      claims.push({ kind: "descriptor", group: "", row, file: normalized });
    }
  }
  // 需求：契约面（`src/endpoint`）声明的组就是浏览器会调的组（宿主半的组没有契约类）。
  if (inEndpointFace) {
    for (const [name, meta] of classes) {
      if (meta.group === "") continue;
      demands.push({ group: meta.group, file: normalized + "#" + name });
    }
  }
  const classFacts: RemoteClassFact[] = [...classes.entries()].map(([name, meta]) => ({
    name,
    group: meta.group,
    base: meta.base,
    own: meta.own,
  }));
  return {
    claims,
    demands,
    edges,
    lists,
    removals,
    classes: classFacts,
    pendingMounts,
    unknown,
  };
}

/**
 * 「remote 组装载入口」的两种行身份：`provideRemoteGroups()` 这个 provide 函数名，或它的实现类。
 *
 * 判据的输入只有这一处：改名时红的是一条字面量，而不是一片不知所以的失配。
 */
export const ENTRY_SERVICE_PROVIDE = "provideRemoteGroups";

/** 装载入口实现类的行身份（清单直接列它、而不是经 `provideRemoteGroups()` 时）。 */
export const ENTRY_SERVICE_ROW = "class:RemoteGroupsDefault";

/**
 * 类声明的基类名：`extends X` 取标识符，`extends fromCordis(A, B)` 取**第一个实参**。
 *
 * 适配行写成 `extends fromCordis(契约, 上游类)`（调用表达式）时，`superClass.name` 是空串——
 * 不解析它，类表里这一行就没有基类，组名继承链在这一步断掉（症状是「有行但没装上」这种指错地方的红）。
 * @param node 类声明的 `superClass` 节点。
 * @returns 基类名；两种形态都认不出来时为空串。
 */
function baseNameOf(node: unknown): string {
  if (propertyOf(node, "type") === "Identifier") return nameOf(node);
  if (!isNodeLike(node) || propertyOf(node, "type") !== "CallExpression") return "";
  if (calleeName(node) !== "fromCordis") return "";
  return nameOf(argsOf(node)[0]);
}

/**
 * 类声明挂载的那个类：`extends X` / `extends fromCordis(…)`。
 *
 * `fromCordis(契约, 实现)` 的**每个**实参都算候选（第一参是我们自己的契约类，上游类常在第二个），
 * 谁来自上游由调用方的 import 表判。
 * @param node 类声明的 `superClass` 节点。
 * @returns 候选的本地名；不是这两种形态时为空数组。
 */
function mountedLocalsOf(node: unknown): readonly string[] {
  if (propertyOf(node, "type") === "Identifier") return [nameOf(node)];
  if (propertyOf(node, "type") !== "CallExpression") return [];
  const expression = node;
  if (!isNodeLike(expression) || calleeName(expression) !== "fromCordis") return [];
  return argsOf(expression)
    .map((argument) => nameOf(argument))
    .filter((name) => name !== "");
}

/**
 * 沿类表解析组名（`@RemoteGroup()` 无名的那批走基类）。
 * @param className 类名。
 * @param classes 类表。
 * @returns 组名；解析不出来为空串。
 */
function resolveGroup(
  className: string,
  classes: Map<string, { group: string; base: string; own: boolean }>,
): string {
  let current = classes.get(className);
  for (let hop = 0; hop < 8 && current !== undefined; hop += 1) {
    if (current.group !== "") return current.group;
    current = current.base === "" ? undefined : classes.get(current.base);
  }
  return "";
}

/** 应用清单文件里的事实。 */
export interface AssemblyFacts {
  /** 清单里点名的清单函数：`provide*` 与**被展开**的辅助函数（`...settingsProviders()`）。 */
  readonly calls: readonly string[];
  /** 文件内部的调用边（辅助函数 → 它展开的清单函数）。 */
  readonly edges: readonly ProvideEdge[];
  /** `without(...)` 剔掉的行。 */
  readonly withouts: readonly string[];
}

/**
 * 解析应用装配清单（`apps/<应用>/src/zephyr.provide.ts`）：只读它点名了哪些清单函数与剔除项。
 * @param source 源码。
 * @returns 清单函数名与剔除的行身份。
 */
export async function assemblyFactsOf(source: string): Promise<AssemblyFacts> {
  const { program } = await parse("assembly.ts", source);
  const calls = new Set<string>();
  const withouts = new Set<string>();
  const edges: ProvideEdge[] = [];
  /** 展开位置（`...f()`）里的调用：清单的骨架就写在这里。 */
  const spreads = new Set<unknown>();
  walk(program, (node) => {
    if (node.type === "SpreadElement") spreads.add(node["argument"]);
  });
  walk(program, (node, context) => {
    if (node.type !== "CallExpression") return;
    const name = calleeName(node);
    if (name === "without") {
      const row = rowOfElement(argsOf(node)[0]);
      if (row !== "") withouts.add(row);
      return;
    }
    if (!name.startsWith("provide") && !spreads.has(node)) return;
    calls.add(name);
    if (context.provider !== "") edges.push({ from: context.provider, to: name });
  });
  return { calls: [...calls], edges, withouts: [...withouts] };
}

/**
 * 清单闭包：从点名的函数出发沿调用边展开，得到「装上的 provide 清单」与「被剔掉的行」。
 * @param input 点名、边、剔除。
 * @returns 装上的清单名、装上的行、被剔掉的行。
 */
export function installedOf(input: {
  readonly calls: readonly string[];
  readonly edges: readonly ProvideEdge[];
  readonly lists: readonly ProvideList[];
  readonly removals: readonly ProvideRemoval[];
  readonly withouts: readonly string[];
}): { readonly provides: ReadonlySet<string>; readonly rows: ReadonlySet<string> } {
  const provides = new Set<string>();
  const queue = [...input.calls];
  while (queue.length > 0) {
    const name = queue.pop();
    if (name === undefined || provides.has(name)) continue;
    provides.add(name);
    for (const edge of input.edges) {
      if (edge.from === name && !provides.has(edge.to)) queue.push(edge.to);
    }
  }
  const removed = new Set<string>(input.withouts);
  for (const removal of input.removals) {
    if (provides.has(removal.from)) removed.add(removal.row);
  }
  const rows = new Set<string>();
  for (const list of input.lists) {
    if (!provides.has(list.provide)) continue;
    for (const row of list.rows) if (!removed.has(row)) rows.add(row);
  }
  return { provides, rows };
}

/** 差集的一项。 */
export interface MissingClaim {
  readonly group: string;
  /** 谁需要它（证据）。 */
  readonly demands: readonly string[];
  /** 有没有认领者（有 = 装了但被剔；没有 = 根本没行）。 */
  readonly claimedSomewhere: boolean;
}

/**
 * 算差集：需求 − 装上的认领。
 *
 * **没有豁免参数**：差集里的每一项都要么补解析、要么修装配。
 * @param input 需求、认领、装上的行、上游模块组名解析。
 * @returns 差集与解析不出来的需求。
 */
export function missingClaimsOf(input: {
  readonly demands: readonly RemoteDemand[];
  readonly claims: readonly RemoteClaim[];
  readonly installedRows: ReadonlySet<string>;
  readonly upstreamGroupsOf: (specifier: string) => readonly string[];
}): { readonly missing: readonly MissingClaim[]; readonly unknown: readonly string[] } {
  const unknown: string[] = [];
  const wanted = new Map<string, string[]>();
  for (const demand of input.demands) {
    const groups = demand.group.startsWith("spec:")
      ? input.upstreamGroupsOf(demand.group.slice("spec:".length))
      : [demand.group];
    if (groups.length === 0) {
      unknown.push("上游 descriptor 的组名解析不出来：" + demand.group + "  (" + demand.file + ")");
      continue;
    }
    for (const group of groups) {
      const evidences = wanted.get(group) ?? [];
      evidences.push(demand.file);
      wanted.set(group, evidences);
    }
  }
  const claimed = new Map<string, boolean>();
  for (const claim of input.claims) {
    // 两种认领的组名指向上游模块：`descriptor`（装配清单交出去装的 descriptor，说明符在 `row` 上）与
    // `mount`（挂载上游类，说明符在 `group` 上）。
    // `handler` / `entryService` / `route` 的组名是现成的；两种 `spec:` 要走上游模块解析。
    const groups =
      claim.kind === "descriptor"
        ? input.upstreamGroupsOf(claim.row.slice("spec:".length))
        : claim.kind === "mount"
          ? input.upstreamGroupsOf(claim.group.slice("spec:".length))
          : [claim.group];
    const installed = claim.row !== "" && input.installedRows.has(claim.row);
    for (const group of groups) {
      claimed.set(group, (claimed.get(group) ?? false) || installed);
    }
  }
  const missing: MissingClaim[] = [];
  for (const [group, evidences] of wanted) {
    if (claimed.get(group) === true) continue;
    missing.push({ group, demands: evidences, claimedSomewhere: claimed.has(group) });
  }
  return { missing, unknown };
}