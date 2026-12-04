// **`@Remote` 方法面投影 + 组名读取**（endpoint 的输入）。
//
// 组名不是 `Context` 键：上游 `super(ctx, "terminalController", { namespace: "terminal" })` 里
// `terminalController` 是**服务名**（contract 的 `@Injectable({ name })`），`terminal` 是**wire 组名**
// （endpoint 的 `@RemoteGroup({ name })`）。两件事，别混。
import { fieldNode, fieldNodes, fieldText, kindOf, nameOf, walkAll, type Node, type ParsedFile } from "./oxc.ts";
import type { RemoteFacts, RemoteMethodFact } from "./project.ts";

/**
 * 上游包的 wire 组名。**两种来源，按顺序试**。
 *
 * 上游有两种写组名的法式：
 * 1. `super(ctx, "<服务名>", { namespace: "<组名>" })` —— 源码里有字面量（`terminal-controller`）；
 * 2. **只写 `@Remote`，组名由 typert-generator 从包名/类名推** —— `src/` 里没有字面量（`web` 这种）。
 *
 * 只扫源码会让方式 2 全部生成不出 endpoint（实测 20 个有 remote 面的包里有 **13 个**中招）。
 * 所以方式 2 退回到读 **`lib/typert.remote-client.ts`**（typert 生成物，已经在）。
 *
 * **分工**：契约成员的类型仍从**源码**读（真类型，见 `project.ts`），只有 `namespace` 这个字符串
 * 允许从产物拿——它是字典式的常量，产物与源码一样可靠。
 * @param files - 该包的解析结果（源码）。 */
export function namespaceOf(files: readonly ParsedFile[]): string | undefined {
  let found: string | undefined;
  for (const file of files) {
    walkAll(file.program, (node) => {
      if (found !== undefined) return;
      if (kindOf(node) !== "CallExpression") return;
      for (const argument of fieldNodes(node, "arguments")) {
        if (kindOf(argument) !== "ObjectExpression") continue;
        for (const property of fieldNodes(argument, "properties")) {
          if (nameOf(fieldNode(property, "key")) !== "namespace") continue;
          const value = fieldText(property, "value", "value");
          if (value !== undefined) found = value;
        }
      }
    });
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * 一个参数在 wire 上是否真的传（`signal` 这类 cancellation 不传）。
 *
 * 上游的 `AbortSignal` 参数是对**宿主**的取消通道，wire 上没有它的位置——gateway 按方法名与
 * 参数表校验，多列一个 `signal` 会让调用直接 fail boundary validation。
 * @param name - 形参名。
 * @param typeName - 形参类型名（`AbortSignal`）。
 * @returns 该传则为 `true`。
 */
function onWire(name: string, typeName: string | undefined): boolean {
  if (typeName === "AbortSignal") return false;
  return name !== "signal" && name !== "_signal";
}

/**
 * 一个 lookup 参数在 wire 上的名字（`agent` → `agentId`）。
 *
 * 规则与 `@local/typert-generator` 的 descriptor 生成同源：lookup 参数按
 * `TypertLookupMap` 的 key 传，wire 名是 `${key}Id`。这里只判**名字**——是否 lookup 由参数名
 * 与上游 lookup 表的 key 同名决定，而那份表在 `typert-protocol` 里；生成器不读它时退回
 * 「已知的 lookup 参数名」这一小张表（`LOOKUP_PARAMS`）。
 */
const LOOKUP_PARAMS: ReadonlySet<string> = new Set(["agent", "session", "workspaceFileScope"]);

/**
 * 一个形参在 wire 上的字段名。
 * @param name - 形参名。
 * @returns wire 名。
 */
export function wireNameOf(name: string): string {
  return LOOKUP_PARAMS.has(name) ? `${name}Id` : name;
}

/**
 * 一个类上的 `@Remote` 方法面。
 * @param files - 该包的解析结果。
 * @param className - 承载 `@Remote` 的类名（如 `TerminalController`）。
 * @returns 方法列表（源码顺序）。
 */
export function remoteMethodsOf(
  files: readonly ParsedFile[],
  className: string,
): RemoteMethodFact[] {
  let declaration: Node | undefined;
  for (const file of files) {
    walkAll(file.program, (node) => {
      if (kindOf(node) !== "ClassDeclaration") return;
      if (nameOf(fieldNode(node, "id")) !== className) return;
      declaration = node;
    });
  }
  if (declaration === undefined) return [];
  const methods: RemoteMethodFact[] = [];
  for (const member of fieldNodes(declaration, "body", "body")) {
    if (!(kindOf(member) ?? "").includes("Method")) continue;
    const decorators = fieldNodes(member, "decorators");
    let decorated = false;
    let mode: "request" | "stream" = "request";
    for (const decorator of decorators) {
      const expression = fieldNode(decorator, "expression");
      const name = nameOf(fieldNode(expression, "callee") ?? expression);
      if (name !== "Remote" && name !== "RemoteMethod") continue;
      decorated = true;
      // `@Remote({ mode: "stream" })` 或 `@RemoteStream(...)`：模式从这里读。
      const args = fieldNodes(expression, "arguments");
      for (const argument of args) {
        if (kindOf(argument) !== "ObjectExpression") continue;
        for (const property of fieldNodes(argument, "properties")) {
          if (nameOf(fieldNode(property, "key")) !== "mode") continue;
          if (fieldText(property, "value", "value") === "stream") mode = "stream";
        }
      }
    }
    if (!decorated) continue;
    const name = nameOf(fieldNode(member, "key"));
    if (name === undefined) continue;
    const parameters: string[] = [];
    for (const param of fieldNodes(member, "value", "params")) {
      const paramName = nameOf(fieldNode(param, "left") ?? param);
      if (paramName === undefined) continue;
      const typeName = nameOf(fieldNode(param, "typeAnnotation", "typeAnnotation", "typeName"));
      if (!onWire(paramName, typeName)) continue;
      parameters.push(wireNameOf(paramName));
    }
    methods.push({ name, mode, parameters });
  }
  return methods;
}

/**
 * 一个上游包的 endpoint 面事实。
 * @param files - 该包的解析结果。
 * @param className - 承载 `@Remote` 的类名。
 * @returns 组名与方法面；没有组名时 `undefined`。
 */
export function remoteFactsOf(
  files: readonly ParsedFile[],
  className: string,
): RemoteFacts | undefined {
  const namespace = namespaceOf(files);
  if (namespace === undefined) return undefined;
  return { namespace, methods: remoteMethodsOf(files, className) };
}
/**
 * 从上游的 typert 产物（`lib/typert.remote-client.ts`）读组名。
 *
 * 为什么需要它：上游有 13 个包只写 `@Remote` 装饰器，组名在 `src/` 里**没有字面量**——
 * 它由 typert-generator 从包名/类名推，只出现在产物里。
 * @param packageDir - 上游包目录（绝对路径）。
 * @returns 组名；产物不存在或没写时 `undefined`。
 */
export async function namespaceFromArtifact(
  packageDir: string,
): Promise<string | undefined> {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const text = await readFile(join(packageDir, "lib", "typert.remote-client.ts"), "utf8").catch(
    () => undefined,
  );
  if (text === undefined) return undefined;
  // 一行 `namespace: 'web'` 就是这个包的组名（一个包一个 remote 面）。
  const match = /namespace:\s*['"]([^'"]+)['"]/u.exec(text);
  return match?.[1];
}
