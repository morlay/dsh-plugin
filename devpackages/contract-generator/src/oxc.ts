// **AST 读口**：把 `oxc-parser` 的返回收窄成可安全读的字段表。
//
// 为什么本包自己有一份而不是 import `@local/typert-generator` 的 `ast.ts`：
// devpackages 的红线是「本层只读清单与源码」，而**包之间互不依赖**是这条红线的落地方式——
// 两个生成器的产物、写区、消费者全不同，共享一层 AST 读口会把它们绑在一起（改一个动另一个）。
// 这一层是纯机械的（30 行），重复比耦合便宜。
import { parseSync as oxcParseSync } from "oxc-parser";

/** 字段表（AST 节点、JSON 对象都是它）。 */
export type Node = Record<string, unknown>;

/** 一份解析结果。 */
export interface ParsedFile {
  readonly path: string;
  readonly source: string;
  readonly program: Node;
}

/**
 * 值是不是字段表。
 * @param value - 待判的值。
 * @returns 是则为 true。
 */
export function isRecord(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 值里的节点列表（非字段表项丢掉）。
 * @param value - 待判的值。
 * @returns 节点列表。
 */
export function listOf(value: unknown): Node[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/**
 * 顺着一串字段取值。
 * @param target - 起点。
 * @param path - 字段路径。
 * @returns 值；中间断了给 `undefined`。
 */
export function fieldValue(target: unknown, ...path: readonly string[]): unknown {
  let current: unknown = target;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

/**
 * 顺着一串字段取子节点。
 * @param target - 起点。
 * @param path - 字段路径。
 * @returns 子节点；不是字段表给 `undefined`。
 */
export function fieldNode(target: unknown, ...path: readonly string[]): Node | undefined {
  const value = fieldValue(target, ...path);
  return isRecord(value) ? value : undefined;
}

/**
 * 顺着一串字段取子节点数组（缺字段给空数组）。
 * @param target - 起点。
 * @param path - 字段路径。
 * @returns 子节点列表。
 */
export function fieldNodes(target: unknown, ...path: readonly string[]): Node[] {
  return listOf(fieldValue(target, ...path));
}

/**
 * 顺着一串字段取字符串。
 * @param target - 起点。
 * @param path - 字段路径。
 * @returns 字符串；不是字符串给 `undefined`。
 */
export function fieldText(target: unknown, ...path: readonly string[]): string | undefined {
  const value = fieldValue(target, ...path);
  return typeof value === "string" ? value : undefined;
}

/**
 * 节点的判别值（ESTree 的 `type`）。
 * @param node - 节点。
 * @returns 类型名。
 */
export function kindOf(node: unknown): string | undefined {
  return fieldText(node, "type");
}

/**
 * 取注解 / 标识符的"名字"文本（`Identifier` / `TSQualifiedName`）。
 * @param node - 节点。
 * @returns 名字；取不到给 `undefined`。
 */
export function nameOf(node: unknown): string | undefined {
  if (!isRecord(node)) return undefined;
  const kind = kindOf(node);
  if (kind === "Identifier" || kind === "PrivateIdentifier") return fieldText(node, "name");
  if (kind === "TSQualifiedName") {
    const left = nameOf(fieldNode(node, "left"));
    const right = nameOf(fieldNode(node, "right"));
    return left === undefined || right === undefined ? undefined : left + "." + right;
  }
  if (kind === "Literal") return fieldText(node, "value");
  return undefined;
}

/**
 * 深度优先遍历全部节点。
 * @param value - 起点。
 * @param visit - 访问回调。
 */
export function walkAll(value: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) walkAll(item, visit);
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value["type"] === "string") visit(value);
  for (const child of Object.values(value)) walkAll(child, visit);
}

/**
 * 解析一份源码。
 * @param path - 文件路径（只用于报错）。
 * @param source - 源码全文。
 * @returns 解析结果。
 */
export function parseSync(path: string, source: string): ParsedFile {
  // oxlint-disable-next-line node/no-sync -- oxc-parser 只有同步入口（纯 CPU 解析，不碰 IO）
  const result = oxcParseSync(path, source, { sourceType: "module" });
  const first = result.errors[0];
  if (first !== undefined) throw new Error(`${path}: 解析失败 ${first.message}`);
  const program = result.program;
  if (!isRecord(program)) throw new Error(path + ": program 不是字段表");
  return { path, source, program };
}
