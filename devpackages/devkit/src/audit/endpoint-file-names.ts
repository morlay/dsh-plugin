// 端点三面的文件名判据：`src/{endpoint,server,ui}` 里带远程装饰器的类，文件名必须是「组名 + 面后缀」。
//
//     src/endpoint/<组>.endpoint.ts          契约（两端共用）
//     src/server/<组>.endpoint.server.ts     宿主实现（`@RemoteGroup()`，组名从契约继承）
//     src/ui/<组>.endpoint.client.ts         浏览器半（`@RemoteClient()`）
//
// **组名**是 `@RemoteGroup({ name })` 上的那个串（wire 上的 `<组>`），文件名取它的 kebab 形态——仓库里
// `src/**` 的 `.ts` 全是小写，组名是驼峰（`fileUploads`）时按 `file-uploads` 落盘。三面同一个词干，
// 一组三个文件一眼对齐；这也是用户要这条判据的原话：「这样才好找，现在 subagents 都没 server」。
//
// **不判什么**：`src/endpoint/` 里**不承载组**的文件（`session-id.ts` / `session-controller.remote.ts`
// 这类共享词汇）没有远程装饰器，天然不在判据里——它们不是「某一组的契约」。
//
// **为什么是工具**：组名是三面唯一的对齐键，但它在契约类上、文件按类名或旧习惯各自命名之后，`rg` 一组
// 的三个文件根本对不上；这种漂移不会让任何东西报错，只会让下一个人找不到宿主实现。
import { readdir, readFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { parse } from "oxc-parser";
import { isAstNode, propertyOf, stringOf } from "../shape.ts";

/** 端点的一个面。 */
export type EndpointFace = "endpoint" | "server" | "client";

/** 一份待判的源文件（读盘那一步在 {@link scanEndpointFileNames}，判据只吃文本）。 */
export interface EndpointSource {
  /** 仓库相对路径（`/` 分隔）。 */
  readonly file: string;
  /** 源码全文。 */
  readonly source: string;
}

/** 一处不合规。 */
export interface EndpointFileViolation {
  /** 仓库相对路径。 */
  readonly file: string;
  /** 违规的类名（报告要能直接找到那一行）。 */
  readonly className: string;
  /** 类所在的面。 */
  readonly face: EndpointFace;
  /** 解析出的组名；解析不出来为空串。 */
  readonly group: string;
  /** 按规则该用的文件名。 */
  readonly expected: string;
  /**
   * `name`：文件名与组名不符；`unknown-group`：组名解析不出来；
   * `missing-contract`：这个组的面没有 API 契约；`misplaced`：端点宿主行没住在 `src/server/`。
   */
  readonly problem: "name" | "unknown-group" | "missing-contract" | "misplaced";
}

/** 一个类在判据里的样子。 */
interface ClassFact {
  readonly name: string;
  /** `extends` 的那个类名（没有为空串；`extends fromCordis(A, B)` 取 **A**）。 */
  readonly base: string;
  /** `extends fromCordis(A, B)` 的 B（上游实现类）；不是这种形态时为空串。 */
  readonly mounted: string;
  /** 是不是 `extends fromCordis(…)`（适配行）。 */
  readonly fromCordis: boolean;
  /** 自己带 `@RemoteGroup` / `@RemoteClient`。 */
  readonly decorated: boolean;
  /** 自己带 `@RemoteClient()`（浏览器半的消费形态，不是宿主行）。 */
  readonly client: boolean;
  /** 自己声明的组名（`@RemoteGroup({ name })`；没写名字为空串）。 */
  readonly group: string;
}

/** 一个包里的一处远程类：包目录 + 类事实（组的继承链按包内优先解析）。 */
interface SourceFact {
  readonly file: string;
  /** 文件的位置：三个端点面、`root`（`src/` 顶层）或 `other`（其它子目录）。 */
  readonly location: EndpointFace | "root" | "other";
  readonly pkg: string;
  readonly fact: ClassFact;
}

/** 预筛用：源码里出现这些串才有可能是端点面的文件（省掉全仓 AST）。 */
const REMOTE_MARKERS: readonly string[] = [
  "@RemoteGroup",
  "@RemoteClient",
  "registerRemoteGroup",
];

/** 面的后缀（判据与规范里的那张表是同一份）。 */
const FACE_SUFFIX: Readonly<Record<EndpointFace, string>> = {
  endpoint: ".endpoint.ts",
  server: ".endpoint.ts",
  client: ".endpoint.client.ts",
};

/**
 * 文件所在的面（按目录判）。
 * @param file - 仓库相对路径。
 * @returns 面；不是端点的三个面时 `undefined`。
 */
export function endpointFaceOf(file: string): EndpointFace | undefined {
  if (/(^|[\\/])src[\\/]endpoint[\\/]/u.test(file)) return "endpoint";
  if (/(^|[\\/])src[\\/]server[\\/]/u.test(file)) return "server";
  if (/(^|[\\/])src[\\/](ui|client)[\\/]/u.test(file)) return "client";
  return undefined;
}

/**
 * 文件在包内相对 `src/` 的位置（判「端点宿主行住哪儿」用）。
 *
 * 与 {@link endpointFaceOf} 的区别：那个只认三个面目录、返回 `undefined` 就等于不判——于是住在
 * `src/` 顶层的端点宿主行（`dsh-shell/src/terminal.service.ts`）一直是绿的。这个函数对任何
 * `src/` 下的文件都给一个位置，让「不该住这儿」也能成为判据。
 * @param file - 仓库相对路径。
 * @returns 面（三个端点目录）、`root`（`src/` 顶层）、`other`（其它子目录）；不在 `src/` 下时 `undefined`。
 */
export function srcLocationOf(file: string): EndpointFace | "root" | "other" | undefined {
  const face = endpointFaceOf(file);
  if (face !== undefined) return face;
  const marker = file.lastIndexOf("/src/");
  if (marker < 0) return file.startsWith("src/") ? "root" : undefined;
  const rest = file.slice(marker + "/src/".length);
  return rest.includes("/") ? "other" : "root";
}

/**
 * 组名 → 文件名词干：驼峰按 `-` 断开、全小写（`fileUploads` → `file-uploads`）。
 *
 * 与仓库其它 `.ts` 的大小写约定一致：`src/**` 里一个驼峰文件名都没有。
 * @param group - wire 组名。
 * @returns 文件名词干。
 */
export function fileStemOf(group: string): string {
  return group.replace(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();
}

/**
 * 一个类按规则该用的文件名。
 * @param group - wire 组名。
 * @param face - 面。
 * @returns 文件名（不含目录）。
 */
export function endpointFileNameOf(group: string, face: EndpointFace): string {
  return fileStemOf(group) + FACE_SUFFIX[face];
}

/**
 * 一个类自己声明的组名（`@RemoteGroup({ name })`）。
 * @param decorators - 装饰器节点列表。
 * @returns 组名；没写名字或不是远程装饰器时为空串。
 */
function declaredGroupOf(decorators: unknown): string {
  if (!Array.isArray(decorators)) return "";
  for (const decorator of decorators) {
    const expression = propertyOf(decorator, "expression");
    const callee = propertyOf(expression, "callee");
    const calleeName = stringOf(callee, "name") ?? stringOf(propertyOf(callee, "property"), "name");
    if (calleeName !== "RemoteGroup") continue;
    const args = propertyOf(expression, "arguments");
    const options = Array.isArray(args) ? args[0] : undefined;
    const properties = propertyOf(options, "properties");
    if (!Array.isArray(properties)) return "";
    for (const entry of properties) {
      const key = propertyOf(entry, "key");
      const keyName = stringOf(key, "name") ?? stringOf(key, "value");
      if (keyName !== "name") continue;
      return stringOf(propertyOf(entry, "value"), "value") ?? "";
    }
  }
  return "";
}

/**
 * 类的基类名：`extends X` 取标识符，`extends fromCordis(A, B)` 取**第一个实参**。
 *
 * 取第一个实参的理由与 `remote-claims.ts` 的 `baseNameOf` 同一条：适配行的契约就是 A，
 * `superClass.name` 对调用表达式是空串，不解析它组名继承链就在这一步断掉。
 * @param node - 类声明节点。
 * @returns 基类名；解析不出来为空串。
 */
function superclassBaseOf(node: object): string {
  const superClass = propertyOf(node, "superClass");
  const direct =
    stringOf(superClass, "name") ?? stringOf(propertyOf(superClass, "property"), "name") ?? "";
  if (direct !== "") return direct;
  return firstArgNameOf(superClass);
}

/**
 * `extends fromCordis(A, B)` 的 B（上游实现类）；不是这种形态时为空串。
 * @param node - 类声明节点。
 * @returns 上游类名。
 */
function superclassMountedOf(node: object): string {
  const superClass = propertyOf(node, "superClass");
  if (!isFromCordisNode(superClass)) return "";
  const args = propertyOf(superClass, "arguments");
  const second = Array.isArray(args) ? args[1] : undefined;
  return stringOf(second, "name") ?? "";
}

/**
 * 这个类是不是 `extends fromCordis(…)`（适配行）。
 * @param node - 类声明节点。
 * @returns 是则为 `true`。
 */
function isFromCordis(node: object): boolean {
  return isFromCordisNode(propertyOf(node, "superClass"));
}

/**
 * 一个 `superClass` 节点是不是 `fromCordis(…)` 调用。
 * @param superClass - `superClass` 节点。
 * @returns 是则为 `true`。
 */
function isFromCordisNode(superClass: unknown): boolean {
  const callee = propertyOf(superClass, "callee");
  return stringOf(callee, "name") === "fromCordis";
}

/**
 * 一个调用表达式的第一个实参名。
 * @param node - 可能是调用表达式的节点。
 * @returns 实参名；不是标识符为空串。
 */
function firstArgNameOf(node: unknown): string {
  const args = propertyOf(node, "arguments");
  const first = Array.isArray(args) ? args[0] : undefined;
  return stringOf(first, "name") ?? "";
}

/**
 * 类上有没有 `@RemoteClient()`（浏览器半的消费形态）。
 * @param decorators - 装饰器节点列表。
 * @returns 有则为 `true`。
 */
function isClientDecorated(decorators: unknown): boolean {
  if (!Array.isArray(decorators)) return false;
  return decorators.some((decorator) => {
    const expression = propertyOf(decorator, "expression");
    const callee = propertyOf(expression, "callee");
    return stringOf(callee, "name") === "RemoteClient";
  });
}

/**
 * 类上有没有远程装饰器（`@RemoteGroup` / `@RemoteClient`；组名与客户端形态各一个）。
 * @param decorators - 装饰器节点列表。
 * @returns 有没有。
 */
function isRemoteDecorated(decorators: unknown): boolean {
  if (!Array.isArray(decorators)) return false;
  return decorators.some((decorator) => {
    const expression = propertyOf(decorator, "expression");
    const callee = propertyOf(expression, "callee");
    const name = stringOf(callee, "name") ?? stringOf(propertyOf(callee, "property"), "name");
    return name === "RemoteGroup" || name === "RemoteClient";
  });
}

/**
 * 源文本里所有类声明的事实。
 * @param file - 仓库相对路径（`oxc` 按它认方言）。
 * @param source - 源码。
 * @param pkg - 包目录（仓库相对）。
 * @returns 事实。
 */
async function factsOf(file: string, source: string, pkg: string): Promise<SourceFact[]> {
  const { program } = await parse(file, source);
  const facts: SourceFact[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!isAstNode(node)) return;
    if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
      const decorators = propertyOf(node, "decorators");
      const fact: ClassFact = {
        name: stringOf(propertyOf(node, "id"), "name") ?? "",
        base: superclassBaseOf(node),
        mounted: superclassMountedOf(node),
        fromCordis: isFromCordis(node),
        decorated: isRemoteDecorated(decorators),
        client: isClientDecorated(decorators),
        group: declaredGroupOf(decorators),
      };
      // 收集**所有**类：宿主实现可以不标装饰器，组名沿 `extends` 从契约继承
      // （`SettingEndpointDefault` 就是这样——它照样调 `registerRemoteGroup`）。
      // 位置用 `srcLocationOf`：它把 `src/` 顶层与其它子目录也标出来，于是「端点宿主行住错地方」
      // 也能成为判据（只认三个面目录时，`dsh-shell/src/terminal.service.ts` 一直是绿的）。
      const location = srcLocationOf(file);
      if (location !== undefined) facts.push({ file, location, pkg, fact });
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "type" || key === "parent") continue;
      visit(value);
    }
  };
  visit(program);
  return facts;
}

/** 一次判定的结果。 */
export interface EndpointNamingReport {
  /** 真的有远程类、因而被判的源文件数（不含只在注释里提了一句的文件）。 */
  readonly files: number;
  /** 不合规的那些。 */
  readonly violations: readonly EndpointFileViolation[];
}

/**
 * 判一组远程类的文件名。
 *
 * 组名的解析顺序：自己声明 → `extends` 的那个类（同包优先，跨包取唯一匹配）→ 都没有就是
 * `unknown-group`（没继承契约的实现类注册时会抛，这里在审计期就红）。
 * @param sources - 待判的源文件。
 * @returns 判了多少份文件，以及不合规的那些。
 */
export async function findEndpointFileViolations(
  sources: readonly EndpointSource[],
): Promise<EndpointNamingReport> {
  const facts: SourceFact[] = [];
  for (const { file, source } of sources) {
    // 收**任何** `src/` 下的文件：不只三个端点目录。端点宿主行住错地方（`src/` 顶层、`ui/`、
    // 别的子目录）也要被判——那正是 `terminal.service.ts` 过去一直绿的原因。
    if (srcLocationOf(file) === undefined) continue;
    facts.push(...(await factsOf(file, source, pkgDirOf(file))));
  }
  // 类名 → 事实（同包一张表；跨包另有一张「名字 → 组名」的表，只在唯一时采用）。
  const byPackage = new Map<string, ClassFact>();
  const groupsByName = new Map<string, Set<string>>();
  for (const { pkg, fact } of facts) {
    if (fact.name === "") continue;
    byPackage.set(pkg + "\u0000" + fact.name, fact);
    if (fact.group === "") continue;
    const seen = groupsByName.get(fact.name) ?? new Set<string>();
    seen.add(fact.group);
    groupsByName.set(fact.name, seen);
  }
  /**
   * 沿 `extends` 找组名。
   * @param start - 起点（一个远程类）。
   * @param pkg - 它所在的包目录。
   * @returns 组名；找不到为空串。
   */
  const groupOf = (start: ClassFact, pkg: string): string => {
    const visited = new Set<string>();
    let current: ClassFact | undefined = start;
    while (current !== undefined) {
      if (current.group !== "") return current.group;
      if (current.base === "" || visited.has(current.base)) return "";
      visited.add(current.base);
      const samePackage = byPackage.get(pkg + "\u0000" + current.base);
      const unique = groupsByName.get(current.base);
      current =
        samePackage ??
        (unique !== undefined && unique.size === 1
          ? {
              name: current.base,
              base: "",
              mounted: "",
              fromCordis: false,
              decorated: false,
              client: false,
              group: [...unique][0] ?? "",
            }
          : undefined);
    }
    return "";
  };
  const violations: EndpointFileViolation[] = [];
  /** 判过的文件（有至少一个「某一组的某个面」的类）。 */
  const judgedFiles = new Set<string>();
  /** 组名 → 它有哪几个面（三件同存同缺的原料）。 */
  const facesOfGroup = new Map<string, Set<EndpointFace>>();
  /** `组名|面` → 那个面的文件（报告用）。 */
  const fileOfGroupFace = new Map<string, string>();
  /** 记一个组的某个面。 */
  const faceSeen = (group: string, face: EndpointFace, file: string): void => {
    const faces = facesOfGroup.get(group) ?? new Set<EndpointFace>();
    faces.add(face);
    facesOfGroup.set(group, faces);
    fileOfGroupFace.set(group + "|" + face, file);
  };
  for (const { file, location, pkg, fact } of facts) {
    const group = groupOf(fact, pkg);
    const className = fact.name === "" ? "(匿名类)" : fact.name;
    // 不承载组的普通类（`session-controller.ts` 这类共享词汇）直接跳过：判据只管端点。
    if (!fact.decorated && group === "") continue;
    judgedFiles.add(file);
    // **端点宿主行必须住 `src/server/`**：三个面目录之外的类，只要它继承了某一组的契约
    // （或自己是带组名的契约），就是端点宿主行——住包根 / 住 `ui/` / 住别的子目录都红。
    // 这条正是 `dsh-shell/src/terminal.service.ts` 过去一直绿的原因：`endpointFaceOf` 只认三个目录。
    if (location === "root" || location === "other") {
      const isHostRow = group !== "" || fact.fromCordis;
      if (isHostRow) {
        violations.push({
          file,
          className,
          face: "server",
          group,
          expected: "src/server/" + (group === "" ? "<组>" : endpointFileNameOf(group, "server")),
          problem: "misplaced",
        });
      }
      continue;
    }
    const face: EndpointFace = location;
    // **`ui/` 里不许有端点宿主行**：那是浏览器半的位置（客户端形态与组件），宿主实现住 `src/server/`。
    // 与「住 `src/` 顶层」同一类问题（职责与位置不符），所以用同一个 `problem`。
    if (face === "client" && (group !== "" || fact.fromCordis)) {
      // **只认宿主行**：`@RemoteClient()` 的客户端形态也是 `extends <契约>`，那正是 `ui/` 该有的东西。
      const isHostRow = !fact.client && (fact.fromCordis || fact.base !== "");
      if (isHostRow) {
        violations.push({
          file,
          className,
          face: "server",
          group,
          expected: "src/server/" + (group === "" ? "<组>" : endpointFileNameOf(group, "server")),
          problem: "misplaced",
        });
        continue;
      }
    }
    if (group === "") {
      violations.push({
        file,
        className,
        face,
        group,
        expected: "<组>" + FACE_SUFFIX[face],
        problem: "unknown-group",
      });
      continue;
    }
    const expected = endpointFileNameOf(group, face);
    faceSeen(group, face, file);
    if (basename(file) === expected) continue;
    violations.push({ file, className, face, group, expected, problem: "name" });
  }
  // 上游组没有自己的实现类（文件里只有 `provide<组>Endpoint`）：名字由**导出名**认，
  // 否则「宿主侧那一个文件」就成了判据的盲区——它恰好是这套命名要救回来的那个面。
  for (const { file, source } of sources) {
    if (endpointFaceOf(file) !== "server") continue;
    for (const declared of provideNamesOf(source)) {
      judgedFiles.add(file);
      const group = lowerFirst(declared.group);
      faceSeen(group, "server", file);
      const expected = endpointFileNameOf(group, "server");
      if (basename(file) === expected) continue;
      violations.push({
        file,
        className: declared.name,
        face: "server",
        group,
        expected,
        problem: "name",
      });
    }
  }
  // **三件同存同缺**（反向那一半：宿主侧 / 浏览器半都有 API 契约）。正向（有契约就得有宿主实现与
  // 浏览器挂载）随各组收口那一轮落地——今天 `session` / `terminal` / `fileReferences` 的宿主是上游
  // controller 自己的行，还没有各自的 `server/*.endpoint.ts`，写死正向会先把它们判红。
  const contracts = new Set(sources.map(({ file }) => file));
  for (const [group, faces] of facesOfGroup) {
    for (const face of ["server", "client"] as const) {
      if (!faces.has(face)) continue;
      const contract = "/src/endpoint/" + fileStemOf(group) + ".endpoint.ts";
      if ([...contracts].some((file) => file.endsWith(contract))) continue;
      const file = fileOfGroupFace.get(group + "|" + face) ?? "";
      violations.push({
        file,
        className: "(组的" + face + "面)",
        face,
        group,
        expected: fileStemOf(group) + ".endpoint.ts",
        problem: "missing-contract",
      });
    }
  }
  // 去重：同一个文件可能同时被「类」与「导出名」两条路认到（上游组的宿主侧文件里也可能带类）。
  const unique = new Map<string, EndpointFileViolation>();
  for (const violation of violations) {
    unique.set(
      [violation.file, violation.face, violation.group, violation.expected, violation.problem].join("|"),
      violation,
    );
  }
  return {
    files: judgedFiles.size,
    violations: [...unique.values()].sort((left, right) => left.file.localeCompare(right.file)),
  };
}

/**
 * 首字母小写（`Llm` → `llm`：导出名里的组名是驼峰）。
 * @param value - 名字。
 * @returns 首字母小写的名字。
 */
function lowerFirst(value: string): string {
  return value === "" ? value : value[0]?.toLowerCase() + value.slice(1);
}

/**
 * 一份源码里导出的 `provide<组>Endpoint`（宿主侧装配函数的命名约定）。
 * @param source - 源码。
 * @returns 组名（导出名去掉 `provide` / `Endpoint` 的那一段）与导出名。
 */
function provideNamesOf(source: string): readonly { readonly name: string; readonly group: string }[] {
  return [...source.matchAll(/export const (provide(\w+?)Endpoint)\b/gu)]
    .map((match) => ({ name: match[1] ?? "", group: match[2] ?? "" }))
    .filter((entry) => entry.group !== "");
}

/**
 * 文件所在的包目录（仓库相对）：`packages/<组>/<包>/src/…` → `packages/<组>/<包>`。
 * @param file - 仓库相对路径。
 * @returns 包目录；不是包内文件时给 `src` 之前的部分。
 */
function pkgDirOf(file: string): string {
  const marker = file.lastIndexOf("/src/");
  return marker < 0 ? file.slice(0, file.lastIndexOf("/")) : file.slice(0, marker);
}

/**
 * 递归找 `packages/<层>/<包>/src` 下的 `.ts` / `.tsx` 源码。
 * @param root - 仓库根的绝对路径。
 * @param dir - 当前目录的绝对路径。
 * @returns 仓库相对的源文件。
 */
async function sourcesUnder(root: string, dir: string): Promise<EndpointSource[]> {
  const found: EndpointSource[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__tests__" || entry.name === "dist")
        continue;
      found.push(...(await sourcesUnder(root, path)));
      continue;
    }
    if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue;
    const source = await readFile(path, "utf8");
    // 预筛：不碰远程面的文件不进 AST（全仓扫一遍只为了几十个类）。
    // `registerRemoteGroup` 一起收：宿主实现可以**只**靠 `extends` 继承组名、不标装饰器。
    if (!REMOTE_MARKERS.some((marker) => source.includes(marker))) continue;
    found.push({ file: relative(root, path).split("\\").join("/"), source });
  }
  return found;
}

/**
 * 扫一遍工作区里的端点三面。
 * @param root - 仓库根。
 * @returns 判了多少份源文件，以及不合规的那些。
 */
export async function scanEndpointFileNames(root: string): Promise<EndpointNamingReport> {
  const groupRoots = join(root, "packages");
  const layers = await readdir(groupRoots, { withFileTypes: true });
  const sources: EndpointSource[] = [];
  for (const layer of layers) {
    if (!layer.isDirectory()) continue;
    const layerDir = join(groupRoots, layer.name);
    for (const pkg of await readdir(layerDir, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      sources.push(...(await sourcesUnder(root, join(layerDir, pkg.name, "src"))));
    }
  }
  return await findEndpointFileViolations(sources);
}