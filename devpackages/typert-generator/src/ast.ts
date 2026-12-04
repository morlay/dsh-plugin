import { readFile } from "node:fs/promises";
import { parseSync } from "oxc-parser";

// 这一层只做"源码 / 声明 → AST"的机械活：解析、遍历、取 JSDoc。所有领域判断都在别处。

/**
 * 外部形状（oxc 的 ESTree 节点、`package.json` 这类）进本层后一律按**字段表**看待：
 * 字段值当 `unknown`，取字段必须过下面这几个读口。读不到就是 `undefined`，不猜、不硬转——
 * 于是"某字段是数组 / 是字符串"这类判断只有一处出口，调用点不用写断言。
 */
export type Node = Record<string, unknown>;

/** 值是不是字段表（AST 节点、清单对象）。 */
export function isRecord(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 值里的节点列表：不是数组就是空数组，数组里非字段表的项丢掉。 */
export function listOf(value: unknown): Node[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** 顺着一串字段取值（`fieldValue(node, "value")`）。 */
export function fieldValue(target: unknown, ...path: readonly string[]): unknown {
  let current: unknown = target;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

/** 顺着一串字段取子节点：`fieldNode(member, "typeAnnotation", "typeAnnotation")`。 */
export function fieldNode(target: unknown, ...path: readonly string[]): Node | undefined {
  const value = fieldValue(target, ...path);
  return isRecord(value) ? value : undefined;
}

/** 顺着一串字段取子节点数组；末段不是数组就是 `undefined`（与"空数组"分开）。 */
export function fieldList(target: unknown, ...path: readonly string[]): Node[] | undefined {
  const value = fieldValue(target, ...path);
  return Array.isArray(value) ? listOf(value) : undefined;
}

/** 顺着一串字段取子节点数组，缺字段按空数组。 */
export function fieldNodes(target: unknown, ...path: readonly string[]): Node[] {
  return fieldList(target, ...path) ?? [];
}

/** 顺着一串字段取字符串（`type` / `name` / `value` 这类标量）。 */
export function fieldText(target: unknown, ...path: readonly string[]): string | undefined {
  const value = fieldValue(target, ...path);
  return typeof value === "string" ? value : undefined;
}

/** 顺着一串字段取数字（`start` / `end`）。 */
export function fieldNumber(target: unknown, ...path: readonly string[]): number | undefined {
  const value = fieldValue(target, ...path);
  return typeof value === "number" ? value : undefined;
}

/** 节点的判别值（ESTree 的 `type`）。 */
export function kindOf(node: unknown): string | undefined {
  return fieldText(node, "type");
}

/** `package.json` 是外部形状：读成字段表，字段由调用方按需收窄；坏 JSON / 不是对象都照常抛。 */
export async function readManifest(path: string): Promise<Node> {
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isRecord(parsed)) throw new Error(`${path}: 清单不是对象`);
  return parsed;
}

export type ParsedFile = {
  path: string;
  source: string;
  program: Node;
  comments: Node[];
};

/** 解析结果 → `ParsedFile`（程序根必须是字段表，否则说明解析器换了形状）。 */
function parsedOf(path: string, source: string, result: ReturnType<typeof parseSync>): ParsedFile {
  const first = result.errors[0];
  if (first !== undefined) {
    throw new Error(`${path}: 解析失败 ${first.message}`);
  }
  const program = result.program;
  if (!isRecord(program)) throw new Error(`${path}: 解析结果的 program 不是字段表`);
  return { path, source, program, comments: listOf(result.comments) };
}

export async function parseFile(path: string): Promise<ParsedFile> {
  const source = await readFile(path, "utf8");
  // oxlint-disable-next-line node/no-sync -- oxc-parser 只有同步入口（纯 CPU 解析，不碰 IO）
  const result = parseSync(path, source, { sourceType: "module" });
  return parsedOf(path, source, result);
}

/** 从内存源码解析（片段分析 / 测试用）。 */
export function parseSource(path: string, source: string): ParsedFile {
  // oxlint-disable-next-line node/no-sync -- oxc-parser 只有同步入口（纯 CPU 解析，不碰 IO）
  const result = parseSync(path, source, { sourceType: "module" });
  return parsedOf(path, source, result);
}

export function walkAll(value: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) walkAll(item, visit);
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value["type"] === "string") visit(value);
  for (const child of Object.values(value)) walkAll(child, visit);
}

/** 紧贴在节点上方（中间只有空白、最多隔一行空行）的块注释就是它的 JSDoc。 */
export function jsDocOf(file: ParsedFile, node: Node): string | undefined {
  const start = fieldNumber(node, "start");
  if (start === undefined) return undefined;
  let best: Node | undefined;
  for (const comment of file.comments) {
    if (kindOf(comment) !== "Block") continue;
    const end = fieldNumber(comment, "end");
    if (end === undefined || end > start) continue;
    const text = fieldText(comment, "value");
    if (text === undefined || !text.startsWith("*")) continue;
    const between = file.source.slice(end, start);
    if (between.trim() !== "") continue;
    if ((between.match(/\n/gu) ?? []).length > 2) continue;
    if (best === undefined || end > (fieldNumber(best, "end") ?? 0)) best = comment;
  }
  return best === undefined ? undefined : (fieldText(best, "value") ?? "");
}

/** 类型类声明：同名函数 / 常量（`export function SessionId`）不是类型，索引与出口表都只认这几种。 */
export function isTypeDeclaration(node: Node): boolean {
  const kind = kindOf(node);
  return (
    kind === "TSInterfaceDeclaration" ||
    kind === "TSTypeAliasDeclaration" ||
    kind === "TSEnumDeclaration" ||
    kind === "ClassDeclaration"
  );
}

/** 取注解的"名字"文本（`Identifier` / `TSQualifiedName`）。 */
export function nameOf(node: Node | null | undefined): string | undefined {
  if (node === null || node === undefined) return undefined;
  const kind = kindOf(node);
  if (kind === "Identifier") return fieldText(node, "name");
  if (kind === "TSQualifiedName") {
    const left = nameOf(fieldNode(node, "left"));
    const right = nameOf(fieldNode(node, "right"));
    return left === undefined || right === undefined ? undefined : `${left}.${right}`;
  }
  return undefined;
}

/** 类型实参（oxc 用 ESTree 的 `typeArguments`）。 */
export function typeArgumentsOf(node: Node): Node[] {
  return fieldNodes(node, "typeArguments", "params");
}

/** 位置：产物里的 `sourceLocation` 用的是 1 基行 / 列。 */
export function locationOf(
  file: ParsedFile,
  node: Node,
): { file: string; line: number; column: number } {
  const start = fieldNumber(node, "start") ?? 0;
  const before = file.source.slice(0, start);
  const lines = before.split("\n");
  return {
    file: file.path,
    line: lines.length,
    column: (lines.at(-1)?.length ?? 0) + 1,
  };
}
