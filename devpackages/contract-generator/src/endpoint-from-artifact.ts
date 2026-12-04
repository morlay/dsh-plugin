// **endpoint 面从 `lib/typert.remote-client.ts` 读，不从源码 AST 推。**
//
// 上游产物里有两样现成的东西：
//   descriptors       组名 / 方法名 / mode / `parameters[].wire` / `cancellation.parameter`
//   TypertRemoteMap   完整的方法签名（参数名、类型、返回类型，且类型都是具名或自包含）
//
// 从源码推会遇到三个**必复发**的坑（都实测过）：
//   ① 事件/方法的载荷类型来自别的包，抽标识符再猜说明符 → 从错的包 import（TS2614）
//   ② `import("./x.ts").Y` 型要跟说明符走，退到包根 → 找不到导出（TS2305）
//   ③ `Parameters<>` 包装会丢掉类型谓词（`error is X` 变成 boolean）
//
// **一句话：产物就是答案，别重建它。**
import { fieldNode, fieldNodes, fieldText, kindOf, nameOf, parseSync, type Node } from "./oxc.ts";

/** 一个 wire 方法（来自产物）。 */
export interface WireMethod {
  /** 方法名（`descriptors[].method`）。 */
  readonly name: string;
  /** `stream` 或 `request`（`descriptors[].mode`，缺省 `request`）。 */
  readonly mode: "request" | "stream";
  /** `@RemoteMethod({ parameters })` 的值（`descriptors[].parameters[].wire`，上游算好的）。 */
  readonly parameters: readonly string[];
  /**
   * 签名源码（`TypertRemoteMap` 切片）。
   *
   * 形如 `(request: JobRequest, signal?: AbortSignal) => Promise<RemoteResult<JobValue>>`。
   * **`signal` 在这里、但不在 `parameters` 数组里**——它属 `cancellation`，wire 上不传。
   */
  readonly signature: string;
}

/** 一个组的 wire 面（全部来自产物）。 */
export interface ArtifactEndpoint {
  /** wire 组名（`descriptors[].namespace`）。 */
  readonly namespace: string;
  readonly methods: readonly WireMethod[];
}

/** 一个产物的全部 wire 面（**可能多组**）。 */
export interface ArtifactEndpoints {
  /**
   * 按组名分组。
   *
   * **一个上游包可能产多个组**：`api/settings-controller` 的产物里同时有
   * `credentials/*` 与 `settings/*`（一个上游包暴露两组 wire 面）。
   * 只取第一组会静默丢掉其余组（实测 `dsh-setting` 少生成了 `settings.endpoint.ts`）。
   */
  readonly groups: readonly ArtifactEndpoint[];
  /** 类型名 → 说明符（产物顶部的 `import type` 段，**包括跨包的**）。 */
  readonly imports: ReadonlyMap<string, string>;
}

/** `descriptors[]` 里一条的元素类型（显式标注，避免 `never[]` 推断）。 */
interface DescriptorRow {
  readonly namespace: string | undefined;
  readonly method: string | undefined;
  readonly mode: string;
  readonly wires: string[];
}

/**
 * 从产物源码读 endpoint 面。
 *
 * 三处 AST 形态（挖过才知道，别重新踩）：
 * - `TypertRemoteMap` 的成员是 **`TSPropertySignature`**（不是 `TSMethodSignature`），
 *   函数类型在 `typeAnnotation.typeAnnotation` 的 **`TSFunctionType`** 里；
 * - `TYPERT_REMOTE` 是 `export const … = { … }`，`descriptors` 是 `ObjectExpression` 数组；
 * - 签名按 `start` / `end` **源码切片**（零隐式依赖，不需要 import 那个 module）。
 * @param source - `lib/typert.remote-client.ts` 全文。
 * @param path - 文件路径（解析报错用）。
 * @returns 组名与方法面；产物里没有 `TYPERT_REMOTE` 时 `undefined`。
 * @throws 产物结构变了（`init` 缺失 / 无 `descriptors`）——那是必须响的信号，不静默。
 */
export function readArtifactEndpoints(source: string, path: string): ArtifactEndpoints | undefined {
  // oxlint-disable-next-line node/no-sync -- oxc-parser 只有同步入口（纯 CPU 解析，不碰 IO）
  const file = parseSync(path, source);

  // ① 类型 import 段：`import type { A, B } from "spec"`。
  const imports = new Map<string, string>();
  // ② `TypertRemoteMap` 的签名，按 `组名/方法名` 索引。
  const signatures = new Map<string, string>();
  // ③ `descriptors[]` 的字段。
  const rows: DescriptorRow[] = [];

  for (const statement of fieldNodes(file.program, "body")) {
    const kind = kindOf(statement);
    if (kind === "ImportDeclaration") {
      const specifier = fieldText(statement, "source", "value");
      if (specifier === undefined) continue;
      for (const item of fieldNodes(statement, "specifiers")) {
        const local = nameOf(fieldNode(item, "local"));
        if (local !== undefined) imports.set(local, specifier);
      }
      continue;
    }
    if (kind === "TSModuleDeclaration") {
      for (const nested of fieldNodes(fieldNode(statement, "body"), "body")) {
        if (kindOf(nested) !== "TSInterfaceDeclaration") continue;
        if (nameOf(fieldNode(nested, "id")) !== "TypertRemoteMap") continue;
        for (const member of fieldNodes(nested, "body", "body")) {
          const key = fieldText(fieldNode(member, "key"), "value");
          if (key === undefined) continue;
          const fnType = fieldNode(member, "typeAnnotation", "typeAnnotation");
          if (fnType === undefined || kindOf(fnType) !== "TSFunctionType") continue;
          const start = fnType["start"];
          const end = fnType["end"];
          if (typeof start !== "number" || typeof end !== "number") continue;
          signatures.set(key, source.slice(start, end).trim());
        }
      }
      continue;
    }
    if (kind !== "ExportNamedDeclaration") continue;
    // `export const TYPERT_REMOTE: X = { descriptors: [...] }`
    const declarator = fieldNodes(fieldNode(statement, "declaration"), "declarations")[0];
    if (declarator === undefined) continue;
    if (nameOf(fieldNode(declarator, "id")) !== "TYPERT_REMOTE") continue;
    const init = fieldNode(declarator, "init");
    if (init === undefined) {
      // **产物结构变了**：`TYPERT_REMOTE` 没有初始化式。那是必须响的信号，不静默。
      throw new Error(path + ": TYPERT_REMOTE 没有初始化式（产物结构变了）");
    }
    for (const property of fieldNodes(init, "properties")) {
      if (nameOf(fieldNode(property, "key")) !== "descriptors") continue;
      for (const item of fieldNodes(property, "value", "elements")) {
        rows.push({
          namespace: stringFieldOf(item, "namespace"),
          method: stringFieldOf(item, "method"),
          mode: stringFieldOf(item, "mode") ?? "request",
          wires: arrayFieldOf(item, "parameters")
            .map((param) => stringFieldOf(param, "wire"))
            .filter((wire): wire is string => wire !== undefined),
        });
      }
    }
  }

  if (rows.length === 0) return undefined;
  // **按 namespace 分组**，不是一个包只取第一组：一个上游包可能暴露多组 wire 面
  // （`api/settings-controller` 同时有 `credentials/*` 与 `settings/*`）。
  const byNamespace = new Map<string, WireMethod[]>();
  for (const row of rows) {
    if (row.namespace === undefined || row.method === undefined) continue;
    const signature = signatures.get(row.namespace + "/" + row.method);
    if (signature === undefined) continue;
    const list = byNamespace.get(row.namespace) ?? [];
    list.push({
      name: row.method,
      mode: row.mode === "stream" ? "stream" : "request",
      parameters: row.wires,
      signature,
    });
    byNamespace.set(row.namespace, list);
  }
  const groups: ArtifactEndpoint[] = [];
  for (const [namespace, methods] of [...byNamespace].sort((left, right) =>
    left[0].localeCompare(right[0]),
  )) {
    groups.push({ namespace, methods });
  }
  if (groups.length === 0) return undefined;
  return { groups, imports };
}

/**
 * 一个对象字面量里某字段的字符串值。
 * @param node - `ObjectExpression` 节点。
 * @param key - 字段名。
 * @returns 字符串值；取不到时 `undefined`。
 */
function stringFieldOf(node: Node, key: string): string | undefined {
  for (const property of fieldNodes(node, "properties")) {
    if (nameOf(fieldNode(property, "key")) !== key) continue;
    const value = fieldText(property, "value", "value");
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * 一个对象字面量里某字段的数组元素。
 * @param node - `ObjectExpression` 节点。
 * @param key - 字段名。
 * @returns 元素节点列表；取不到时空数组。
 */
function arrayFieldOf(node: Node, key: string): Node[] {
  for (const property of fieldNodes(node, "properties")) {
    if (nameOf(fieldNode(property, "key")) === key) {
      return fieldNodes(property, "value", "elements");
    }
  }
  return [];
}
