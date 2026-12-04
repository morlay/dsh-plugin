// **AST 投影**：从上游源码读出 contract 的成员面与 endpoint 的 `@Remote` 方法面。
//
// 只做「读」，不做「怎么排」——渲染在 `render.ts`。
//
// 为什么从源码读而不是从 typert 产物：产物的 `typeSymbol` 对内联类型只有
// `#terminal/attach:result` 这种字符串（拿不到形状），源码的 `returnType` 是真类型，
// `AbortSignal` 与泛型自然就对。
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  fieldNodes,
  type Node,
  fieldNode,
  fieldText,
  fieldValue,
  kindOf,
  nameOf,
  parseSync,
  walkAll,
  type ParsedFile,
} from "./oxc.ts";

/** 一个 contract 成员。 */
export interface ContractMember {
  /** 成员名。 */
  readonly name: string;
  /** 上游那个类的成员形态：`getter` / `method` / `property`。 */
  readonly kind: "getter" | "method" | "property";
  /**
   * **签名原文**（源码切片）：`(spec: JobSpec): JobId` 或 `: JobView`（属性只有类型部分）。
   *
   * 为什么要抄原文而不是写 `Parameters<X["m"]>` / `ReturnType<X["m"]>`：
   * - 可读性：那些包装要跳去上游看；完整签名一眼看到形参与类型；
   * - **类型谓词**：`ReturnType` 会把 `e is X` 压成 boolean；
   * - IDE 跳转与重载也都在原文里。
   *
   * 这与 endpoint 面从 `TypertRemoteMap` 抄签名是同一套做法：**产物/源码就是答案，别重建它**。
   */
  readonly signature?: string | undefined;
  /**
   * 签名里**类型位置**引用的名字（AST 抽的，不是正则）。
   *
   * 为什么不能用签名文本 + 正则：签名里同时有
   * - 类型引用（`spec: JobSpec`）、
   * - **值引用**（`ReturnType<typeof observeJobOutput>` 里的函数名）、
   * - **命名空间别名**（`import * as McpClient` 之后 `McpClient.X` 里的 `McpClient`）。
   * 三者文本上都像「大写开头的名字」，但只有第一种能当类型 import。
   * （实测：`McpClient` 是 `import * as` 的别名、`ApprovalCommand` 是 React 组件。）
   */
  readonly typeRefs?: readonly string[] | undefined;
}

/** 一个 `@Remote` 方法。 */
export interface RemoteMethodFact {
  /** 方法名。 */
  readonly name: string;
  /** `stream` 或 `request`（`@Remote` 默认）。 */
  readonly mode: "request" | "stream";
  /** **wire 上真传的**形参名（`signal` 这类 cancellation 不入）。 */
  readonly parameters: readonly string[];
}

/** 一个上游包的 endpoint 面事实。 */
export interface RemoteFacts {
  /** `super(ctx, "<服务名>", { namespace: "<组名>" })` 的组名。 */
  readonly namespace: string;
  readonly methods: readonly RemoteMethodFact[];
}

/** 可实例化的类成员节点类型（`abstract` 与具体两种都要）。 */
const MEMBER_KINDS: ReadonlySet<string> = new Set([
  "MethodDefinition",
  "PropertyDefinition",
  "TSAbstractMethodDefinition",
  "TSAbstractPropertyDefinition",
]);

/**
 * 从一份源码里找一个类声明（同名取**最后一个**：上游常有 re-export 引用）。
 * @param files - 解析结果。
 * @param className - 类名。
 * @returns 类声明节点；找不到 `undefined`。
 */
function classOf(files: readonly ParsedFile[], className: string): Node | undefined {
  let found: Node | undefined;
  for (const file of files) {
    // **`export default class X` 要单独认**：它在 AST 里是 `ExportDefaultDeclaration` 包着
    // `ClassDeclaration`。实测 `UiResponsiveService` 就是这种——只按语句层的 `id.name` 找会得到空契约
    // （`walkAll` 能进去，但先命中 `ExportDefaultDeclaration` 那一层会挡住）。
    for (const statement of fieldNodes(file.program, "body")) {
      if (kindOf(statement) !== "ExportDefaultDeclaration") continue;
      const declaration = fieldNode(statement, "declaration");
      if (declaration === undefined) continue;
      const kind = kindOf(declaration);
      if (kind !== "ClassDeclaration" && kind !== "TSInterfaceDeclaration") continue;
      const declaredName = nameOf(fieldNode(declaration, "id"));
      if (declaredName !== undefined && declaredName !== className) continue;
      found = declaration;
    }
    if (found !== undefined) return found;
    walkAll(file.program, (node) => {
      const kind = kindOf(node);
      // **认 class 与 interface 两种**：上游的 `Context` 服务类型有 38 个是 interface
      // （`CuaPrograms` / `Shortcuts` / `UiSessionService` …）。只找 class 会让它们的契约变成
      // **空令牌**——上游有 `release(agent)` 这样的公开方法，而生成物一个成员都没有。
      if (kind !== "ClassDeclaration" && kind !== "TSInterfaceDeclaration") return;
      if (nameOf(fieldNode(node, "id")) !== className) return;
      found = node;
    });
  }
  return found;
}

/**
 * 一个类成员的**签名原文**（源码切片）。
 *
 * 方法给 `(形参): 返回`；getter / 属性给 `: 类型`。取不到时 `undefined`（渲染层退回索引访问）。
 * @param file - 解析结果（要 `source`）。
 * @param member - 成员节点。
 * @param isMethod - 是不是方法。
 * @returns 签名原文。
 */
function signatureOfMember(
  file: ParsedFile,
  member: Node,
  isMethod: boolean,
): { readonly signature: string; readonly typeRefs: readonly string[] } | undefined {
  if (isMethod) {
    const value = fieldNode(member, "value");
    if (value === undefined) return undefined;
    const params = fieldNodes(value, "params");
    const returned = fieldNode(value, "returnType", "typeAnnotation");
    const paramsText = params
      .map((param) => sliceNode(file, param))
      .filter((text): text is string => text !== undefined);
    if (paramsText.length !== params.length) return undefined;
    // **泛型参数要带上**：`append<K extends keyof X>(...)` 的 `<K ...>` 挂在
    // `typeParameters` 上，漏了它产物里就是 `type: K` 而 K 未声明（实测 `dsh-timeline`）。
    const generics = sliceNode(file, fieldNode(value, "typeParameters"));
    const genericsText = generics === undefined ? "" : generics;
    const returnedText = returned === undefined ? "void" : (sliceNode(file, returned) ?? "void");
    return {
      signature: genericsText + "(" + paramsText.join(", ") + "): " + returnedText,
      typeRefs: typeRefsOf(member),
    };
  }
  // getter：`value` 是 `FunctionExpression`，类型在它的 `returnType` 上。
  const value = fieldNode(member, "value");
  const getterReturned = fieldNode(value, "returnType", "typeAnnotation");
  if (getterReturned !== undefined) {
    const text = sliceNode(file, getterReturned);
    if (text !== undefined) return { signature: ": " + text, typeRefs: typeRefsOf(member) };
  }
  // 属性：`typeAnnotation` 直接挂在成员上。
  const annotation = fieldNode(member, "typeAnnotation", "typeAnnotation");
  if (annotation !== undefined) {
    const text = sliceNode(file, annotation);
    if (text !== undefined) return { signature: ": " + text, typeRefs: typeRefsOf(member) };
  }
  return undefined;
}

/**
 * 一个节点下**类型位置**出现的名字（AST 遍历，不靠正则）。
 *
 * 只收这两种形态：
 * - `TSTypeReference` 的 `typeName`（`JobSpec` / `ReadonlyArray<JobSpec>` 里的两个都收）；
 * - `TSTypeQuery` 的 `exprName`（`typeof foo`）——**但 `typeof` 之后的名字是值不是类型**，
 *   所以这里**不收**（返回它会让下游去找一个"类型"却找到函数/常量）。
 *
 * 明确排除：
 * - `TSQualifiedName` 的**左侧**（`McpClient.ListResult` 里的 `McpClient` 是命名空间别名，不是类型）；
 * - 任何非类型位置的标识符（组件名、函数名、变量名）。
 * @param node - 起点（成员的 `typeAnnotation` / `params` / `returnType`）。
 * @returns 类型名列表（去重、源码顺序）。
 */
function typeRefsOf(node: Node | undefined): string[] {
  const found: string[] = [];
  if (node === undefined) return found;
  const visit = (current: unknown): void => {
    if (typeof current !== "object" || current === null) return;
    const candidate = current;
    const kind = kindOf(candidate);
    if (kind === "TSTypeReference") {
      const typeName = fieldNode(candidate, "typeName");
      // `McpClient.ListResult` 是 `TSQualifiedName`：左侧是命名空间别名，不是类型。
      if (typeName !== undefined && kindOf(typeName) === "Identifier") {
        const name = nameOf(typeName);
        if (name !== undefined) found.push(name);
      }
    }
    // **`TSTypeQuery`（`typeof X`）整棵子树跳过**：里面的 X 是值。
    if (kind === "TSTypeQuery") return;
    for (const value of Object.values(candidate)) {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        continue;
      }
      visit(value);
    }
  };
  visit(node);
  return [...new Set(found)];
}
/**
 * 一个节点的源码原文。
 * @param file - 解析结果。
 * @param node - 节点。
 * @returns 原文；范围不可用时 `undefined`。
 */
function sliceNode(file: ParsedFile, node: Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  const start = node["start"];
  const end = node["end"];
  if (typeof start !== "number" || typeof end !== "number") return undefined;
  return file.source.slice(start, end).trim();
}

/**
 * 一个上游 **interface** 的公开成员面。
 *
 * AST 形态与 class 不同，这四点必须分开处理：
 * - 成员是 `TSMethodSignature` / `TSPropertySignature`（class 那边是 `MethodDefinition` /
 *   `PropertyDefinition`），**没有 `value`**（interface 方法没有方法体）；
 * - **没有 `accessibility` / `static`**——interface 成员天生公开，按 class 的规则过滤会把它们全滤掉；
 * - **没有 getter / setter**：`readonly x: T` 等价于 getter，统一记 `property` 即可；
 * - 成员挂在 `body.body`（`TSInterfaceBody`），路径与 class 的一样。
 * @param declaration - `TSInterfaceDeclaration` 节点。
 * @returns 成员列表（源码顺序）。
 */
function interfaceMembersOf(file: ParsedFile, declaration: Node): ContractMember[] {
  const members: ContractMember[] = [];
  for (const member of fieldNodes(declaration, "body", "body")) {
    const kind = kindOf(member) ?? "";
    if (kind !== "TSMethodSignature" && kind !== "TSPropertySignature") continue;
    const name = nameOf(fieldNode(member, "key"));
    if (name === undefined || name.startsWith("#")) continue;
    members.push({
      name,
      kind: kind === "TSMethodSignature" ? "method" : "property",
      // interface 的签名在成员节点自己身上（`params` / `returnType` / `typeAnnotation`），
      // 没有 class 那层 `value` —— 见下面的 `signatureOfInterfaceMember`。
      signature: signatureOfInterfaceMember(file, member, kind === "TSMethodSignature"),
      // 类型位置的名字同样从 AST 抽（不靠正则扫签名文本）。
      typeRefs: typeRefsOf(member),
    });
  }
  return members;
}

/**
 * 一个 **interface** 成员的签名原文。
 *
 * 与 class 的差别：签名**直接在成员节点上**，没有 `value` 那一层。
 * @param file - 解析结果。
 * @param member - 成员节点。
 * @param isMethod - 是不是方法。
 * @returns 签名原文；取不到时 `undefined`。
 */
function signatureOfInterfaceMember(
  file: ParsedFile,
  member: Node,
  isMethod: boolean,
): string | undefined {
  const returned = fieldNode(member, "returnType", "typeAnnotation");
  if (isMethod) {
    const params = fieldNodes(member, "params");
    const paramsText = params
      .map((param) => sliceNode(file, param))
      .filter((text): text is string => text !== undefined);
    if (paramsText.length !== params.length) return undefined;
    const returnedText = returned === undefined ? "void" : (sliceNode(file, returned) ?? "void");
    return "(" + paramsText.join(", ") + "): " + returnedText;
  }
  const annotation = fieldNode(member, "typeAnnotation", "typeAnnotation");
  if (annotation === undefined) return undefined;
  const text = sliceNode(file, annotation);
  return text === undefined ? undefined : ": " + text;
}

/**
 * 一个上游类的**公开成员面**（contract 投影的基准）。
 *
 * 口径：
 * - 只认 `MEMBER_KINDS` 里的四种节点（`abstract` 方法在 AST 里是 `TSAbstractMethodDefinition`，
 *   漏了它 `SubprocessRuntime` 会只剩 `constructor`）；
 * - 排除 `constructor`、`private` / `protected`、`#` 开头的私有名、`static`；
 * - getter 记 `getter`（上游 `get sandboxMode()` → 契约里 `readonly sandboxMode`），方法记 `method`，
 *   字段记 `property`。
 * @param files - 该包的解析结果。
 * @param className - 类名（`Context` 的类型名）。
 * @returns 成员列表（源码顺序）；找不到类时给空。
 */
export function membersOf(files: readonly ParsedFile[], className: string): ContractMember[] {
  const declaration = classOf(files, className);
  if (declaration === undefined) return [];
  // interface 与 class 的成员形态不同，分开走（见 `interfaceMembersOf`）。
  if (kindOf(declaration) === "TSInterfaceDeclaration") {
    // **interface 的 `extends` 也要跟**：`UiSessionService extends UiSession` 的成员全在父接口上，
    // 只读自己那一层会得到空令牌（实测 `ui-session.contract.ts` 是空的）。
    const collected = new Map<string, ContractMember>();
    // **父接口可能来自另一个文件**：按名字在整包里找它、取它自己的 file（切片要用对 source）。
    const fileOfDeclaration = (target: Node): ParsedFile | undefined =>
      files.find((item) => {
        let hit = false;
        walkAll(item.program, (candidate) => {
          if (candidate === target) hit = true;
        });
        return hit;
      });
    const visitInterface = (node: Node, seen: ReadonlySet<string>): void => {
      const own = nameOf(fieldNode(node, "id")) ?? "";
      if (seen.has(own)) return;
      const next = new Set([...seen, own]);
      const owner = fileOfDeclaration(node);
      if (owner !== undefined) {
        for (const member of interfaceMembersOf(owner, node)) {
          if (!collected.has(member.name)) collected.set(member.name, member);
        }
      }
      for (const heritage of fieldNodes(node, "extends")) {
        const parentName = nameOf(fieldNode(heritage, "expression") ?? heritage);
        if (parentName === undefined) continue;
        const parent = classOf(files, parentName);
        if (parent !== undefined && kindOf(parent) === "TSInterfaceDeclaration") {
          visitInterface(parent, next);
        }
      }
    };
    visitInterface(declaration, new Set());
    return [...collected.values()];
  }
  const members: ContractMember[] = [];
  for (const member of fieldNodes(declaration, "body", "body")) {
    if (!MEMBER_KINDS.has(kindOf(member) ?? "")) continue;
  // 声明来自哪个文件（切片要用对 source）——`classOf` 只返回节点，这里反查一次。
  const declarationFile: ParsedFile | undefined =
    files.find((item) => {
      let hit = false;
      walkAll(item.program, (candidate) => {
        if (candidate === declaration) hit = true;
      });
      return hit;
    }) ?? files[0];
    const accessibility = fieldText(member, "accessibility");
    if (accessibility === "private" || accessibility === "protected") continue;
    if (fieldValue(member, "static") === true) continue;
    const name = nameOf(fieldNode(member, "key"));
    if (name === "constructor") {
      // **构造函数参数属性**（`constructor(ctx: Context, public config: Config)`）也是公开成员：
      // `public config` / `readonly config` 会被 TS 编成实例字段，消费方读得到它。
      // 漏读会让覆盖守卫报「契约少了 `config`」（实测 `dsh-permission` 的 `ApprovalService`）。
      for (const param of fieldNodes(member, "value", "params")) {
        // 参数属性在 AST 里是 `TSParameterProperty`，名字在它的 `parameter` 字段里
        // （不是 `left`——那是赋值模式用的）。实测：`kind=TSParameterProperty accessibility=public`，
        // 而 `nameOf(param)` 返回 `undefined`。
        if (kindOf(param) !== "TSParameterProperty") continue;
        const inner = fieldNode(param, "parameter");
        const paramName = nameOf(inner);
        if (paramName !== undefined) members.push({ name: paramName, kind: "property" });
      }
      continue;
    }
    if (name === undefined || name.startsWith("#")) continue;
    const kind = kindOf(member) ?? "";
    const isMethod = kind.includes("Method");
    const accessor = fieldText(member, "kind");
    // **getter 要按「非方法」取签名**：
    // 上游 `get sandboxMode(): SandboxMode | undefined` 在 AST 里是 `MethodDefinition`（`isMethod` 为 true），
    // 但它的类型挂在 `value.returnType` 上，按方法取会拼成 `(…)` 形态，再被渲染成
    // `abstract readonly sandboxMode()`——`readonly` 加在方法上是 TS1024（实测 12 处）。
    const isAccessorGetter = accessor === "get";
    members.push({
      name,
      kind: isMethod ? (isAccessorGetter ? "getter" : "method") : "property",
      ...(declarationFile === undefined
        ? {}
        : (() => {
            const detail = signatureOfMember(declarationFile, member, isMethod && !isAccessorGetter);
            return detail === undefined
              ? {}
              : { signature: detail.signature, typeRefs: detail.typeRefs };
          })()),
    });
  }
  return members;
}
/**
 * 递归列一个目录下的 `.ts`（跳过 `node_modules` / `dist` / 测试）。
 * @param dir - 目录。
 * @returns 文件绝对路径。
 */
async function sourceFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (["node_modules", "dist", "__tests__", "tests"].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await sourceFiles(path)));
      continue;
    }
    if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) found.push(path);
  }
  return found;
}

/**
 * 解析一个上游包 `src/**` 下的全部源码。
 * @param packageDir - 包目录绝对路径。
 * @returns 解析结果（按路径排序，稳定）。
 */
export async function parsePackage(packageDir: string): Promise<ParsedFile[]> {
  const files = (await sourceFiles(join(packageDir, "src"))).sort();
  const parsed: ParsedFile[] = [];
  for (const file of files) {
    const text = await readFile(file, "utf8");
    // oxlint-disable-next-line node/no-sync -- oxc-parser 只有同步入口（纯 CPU 解析，不碰 IO）
    parsed.push(parseSync(file, text));
  }
  return parsed;
}
/**
 * 一个上游类是不是 **`abstract`**（契约该逐成员投影）还是**具体类**（该单成员包装）。
 *
 * 判定靠 AST 的 `abstract` 修饰符，**不靠猜名字、不靠跨文件类型**——这是这支判据可靠的原因。
 * @param files - 该包的解析结果。
 * @param className - 类名（`Context` 的类型名）。
 * @returns 是 `abstract class` 则为 `true`；找不到类时 `undefined`。
 */
export function isAbstractClass(
  files: readonly ParsedFile[],
  className: string,
): boolean | undefined {
  const declaration = classOf(files, className);
  if (declaration === undefined) return undefined;
  return fieldValue(declaration, "abstract") === true;
}
/**
 * 上游 `Context` 成员的**原始声明**（细信息：`import` 路径、`typeof` 值）。
 *
 * 清单里只有「键 → 首个标识符」，对下面两种形态不够：
 * - `inputTriggers: import("./contract.ts").InputTriggerServiceContract`；
 * - `dshHomePath?: typeof dshHomePath`。
 * @param files - 该包的解析结果。
 * @returns 键 → 原始声明。
 */
export interface ContextDeclaration {
  readonly key: string;
  /** `import("<路径>")` 的路径（相对**声明所在文件**）。 */
  readonly importPath?: string;
  /**
   * 声明所在文件的绝对路径。
   *
   * **`importPath` 是相对它的**，不是相对包根——实测 `sessions: import("./contract/sessions.ts").ISessions`
   * 里的 `./` 指的是 `src/client/index.ts` 那一层。按包根拼会找不到文件。
   */
  readonly declaredIn?: string;
  /** `import(...)` 里的类型名。 */
  readonly importTypeName?: string;
  /** 是 `typeof <值>` —— 挂的是值不是服务面。 */
  readonly valueType?: boolean;
}

/**
 * 读一个上游包 `Context` 成员的原始声明。
 * @param files - 该包的解析结果。
 * @returns 键 → 原始声明。
 */
export function contextDeclarationsOf(
  files: readonly ParsedFile[],
): Map<string, ContextDeclaration> {
  const out = new Map<string, ContextDeclaration>();
  for (const file of files) {
    walkAll(file.program, (statement) => {
      if (kindOf(statement) !== "TSModuleDeclaration") return;
      const moduleName =
        fieldText(statement, "id", "value") ?? fieldText(statement, "id", "name") ?? "";
      if (moduleName !== "@deepseek-ai/cordis") return;
      const body = fieldNode(statement, "body");
      if (body === undefined || kindOf(body) !== "TSModuleBlock") return;
      for (const nested of fieldNodes(body, "body")) {
        if (kindOf(nested) !== "TSInterfaceDeclaration") continue;
        if (nameOf(fieldNode(nested, "id")) !== "Context") continue;
        for (const member of fieldNodes(nested, "body", "body")) {
          if (kindOf(member) !== "TSPropertySignature") continue;
          const key = nameOf(fieldNode(member, "key"));
          if (key === undefined) continue;
          const annotation = fieldNode(member, "typeAnnotation", "typeAnnotation");
          if (annotation === undefined) continue;
          const kind = kindOf(annotation);
          // `typeof dshHomePath` —— 挂的是值。
          if (kind === "TSTypeQuery") {
            out.set(key, { key, valueType: true });
            continue;
          }
          // `import("./contract.ts").X` —— 拿到路径与类型名。
          if (kind === "TSImportType") {
            // `TSImportType` 的路径字段是 **`source`**（不是 `argument`——那是 `import()` 表达式的）。
            // 实测键：`{ type, source, options, qualifier, typeArguments, start, end }`。
            const importPath = fieldText(annotation, "source", "value");
            const importTypeName = nameOf(fieldNode(annotation, "qualifier"));
            if (importPath !== undefined && importTypeName !== undefined) {
              out.set(key, { key, importPath, importTypeName, declaredIn: file.path });
            }
            continue;
          }
          out.set(key, { key });
        }
      }
    });
  }
  return out;
}
/**
 * 该包源码里「类型名 → import 说明符」的映射。
 *
 * 用途：events 的签名里出现的类型可能在**别的上游包**（`SessionId` 来自 `dsh-session`，
 * 而事件属于 `dsh-agent-loop`）。只按「都从本包 import」写会得到 TS2614。
 *
 * 口径：
 * - 本包**定义**的名字（`export class` / `interface` / `type X =` / `enum`）→ 包名本身；
 * - 本包**从别处 import** 的（`import type { X } from "spec"`）→ 那个 `spec`；
 * - 本包**从别处 import 后又 re-export** 的 → 那个 `spec`（消费者该从定义处取，不是从转发处）；
 * - 查不到的不入表（调用方会跳过它，让它变成编译错而不是塞错包名）。
 * @param files - 该包的解析结果。
 * @param packageName - 本包名（本包定义的类型用它）。
 * @returns 类型名 → 说明符。
 */
export function typeOriginsOf(
  files: readonly ParsedFile[],
  packageName: string,
): Map<string, string> {
  const origins = new Map<string, string>();
  for (const file of files) {
    for (const statement of fieldNodes(file.program, "body")) {
      const kind = kindOf(statement);
      // 本包定义的：`export class/interface/enum` 与 `export type X =`。
      if (kind === "ExportNamedDeclaration") {
        const declaration = fieldNode(statement, "declaration");
        const declaredKind = kindOf(declaration);
        if (
          declaredKind === "ClassDeclaration" ||
          declaredKind === "TSInterfaceDeclaration" ||
          declaredKind === "TSEnumDeclaration" ||
          declaredKind === "TSTypeAliasDeclaration" ||
          declaredKind === "FunctionDeclaration"
        ) {
          const name = nameOf(fieldNode(declaration, "id"));
          if (name !== undefined) origins.set(name, packageName);
        }
        // `export { X } from "spec"` / `export type { X } from "spec"` —— 转发，取定义处的 spec。
        const source = fieldText(statement, "source", "value");
        if (source !== undefined) {
          for (const specifier of fieldNodes(statement, "specifiers")) {
            const local = nameOf(fieldNode(specifier, "local"));
            if (local !== undefined) origins.set(local, source);
          }
        }
      }
      // 本包 import 的：`import type { X } from "spec"`。
      if (kind === "ImportDeclaration") {
        const source = fieldText(statement, "source", "value");
        if (source === undefined) continue;
        for (const specifier of fieldNodes(statement, "specifiers")) {
          const local = nameOf(fieldNode(specifier, "local"));
          if (local !== undefined) origins.set(local, source);
        }
      }
    }
  }
  return origins;
}