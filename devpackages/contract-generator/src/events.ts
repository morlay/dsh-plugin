// **events 投影**：上游 `declare module "@deepseek-ai/cordis"` 里 `interface Events` 的成员。
//
// 上游用 `ctx.emit("tools/execute", …)` / `ctx.waterfall("agent/request", …)` 派发；
// 我们用同名的事件令牌订阅——**`super("<上游事件名>")` 的字符串必须逐字等于上游的名字**，
// 那是两端互通的关键。
import {
  fieldNode,
  fieldNodes,
  fieldText,
  kindOf,
  nameOf,
  type Node,
  walkAll,
  type ParsedFile,
} from "./oxc.ts";

/** 上游事件的派发模式（`@mode` 标签）。 */
export type EventMode = "emit" | "waterfall" | "parallel" | "tag" | "bail" | "serial";

/** 一个事件事实。 */
export interface EventFact {
  /** 上游事件名（`tools/execute`）。 */
  readonly name: string;
  /** `@mode` 标签；没有时 `emit`。 */
  readonly mode: EventMode;
  /** 参数类型文本（源码原文，已去掉 waterfall 的 `next`）。 */
  readonly parameters: readonly string[];
  /** 返回类型文本（`void` 也要能表达）。 */
  readonly returned: string;
}

/**
 * 一段 JSDoc 里的 `@mode` 值。
 * @param doc - JSDoc 文本。
 * @returns 模式；没有 `@mode` 时 `emit`。
 */
function modeOf(doc: string | undefined): EventMode {
  const match = doc === undefined ? null : /@mode\s+(\w+)/u.exec(doc);
  const value = match?.[1];
  if (value === "waterfall" || value === "parallel" || value === "tag") return value;
  if (value === "bail" || value === "serial") return value;
  return "emit";
}

/**
 * 节点类型标注的源码原文。
 *
 * 用源码切片而不是重新渲染：`typeAnnotation` 的原文最准，重建 AST 文本会漏泛型与联合。
 * @param file - 解析结果。
 * @param node - 带 `typeAnnotation` 的节点。
 * @returns 类型文本；没有标注时 `undefined`。
 */
function textOf(file: ParsedFile, node: Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  // `typeAnnotation` 是**对象**不是数组：`fieldNodes` 只认数组，这里要用 `fieldNode`。
  const annotation = fieldNode(node, "typeAnnotation");
  if (annotation === undefined) return undefined;
  const start = annotation["start"];
  const end = annotation["end"];
  if (typeof start !== "number" || typeof end !== "number") return undefined;
  // `typeAnnotation` 节点的范围含前导 `:`，切掉它。
  return file.source.slice(start, end).trim().replace(/^:/u, "").trim();
}

/**
 * 紧贴节点上方的块注释文本（JSDoc）。
 * @param file - 解析结果。
 * @param node - 目标节点。
 * @returns 注释文本；没有时 `undefined`。
 */
function commentAbove(file: ParsedFile, node: Node): string | undefined {
  const start = node["start"];
  if (typeof start !== "number") return undefined;
  const before = file.source.slice(0, start);
  const match = /\/\*\*([\s\S]*?)\*\/\s*$/u.exec(before);
  return match?.[1];
}

/**
 * 一个上游包里声明的全部事件。
 *
 * 只看 `declare module "@deepseek-ai/cordis"` 的 `interface Events`——别的 `declare module`
 * （`"<包名>/client"` 这类槽位参数表）不是事件。
 * @param files - 该包的解析结果。
 * @returns 事件列表（按事件名排序）。
 */
export function eventsOf(files: readonly ParsedFile[]): EventFact[] {
  const found: EventFact[] = [];
  for (const file of files) {
    walkAll(file.program, (statement) => {
      if (kindOf(statement) !== "TSModuleDeclaration") return;
      const moduleName =
        fieldText(statement, "id", "value") ?? fieldText(statement, "id", "name") ?? "";
      if (moduleName !== "@deepseek-ai/cordis") return;
      // `body` 是**对象**（`TSModuleBlock`），不是数组。
      const body = fieldNode(statement, "body");
      if (body === undefined || kindOf(body) !== "TSModuleBlock") return;
      for (const nested of fieldNodes(body, "body")) {
        if (kindOf(nested) !== "TSInterfaceDeclaration") continue;
        if (nameOf(fieldNode(nested, "id")) !== "Events") continue;
        for (const member of fieldNodes(nested, "body", "body")) {
          if (kindOf(member) !== "TSMethodSignature") continue;
          const nameNode = fieldNode(member, "key");
          const name = fieldText(nameNode, "value") ?? fieldText(nameNode, "name") ?? undefined;
          if (name === undefined) continue;
          const mode = modeOf(commentAbove(file, member));
          const params = fieldNodes(member, "params");
          // **跳过名为 `this` 的形参**：它是 TypeScript 的「显式 this」，描述监听者绑定的上下文
          // （`'session/created'(this: Scoped<Session>, session: Session)`），**不是 payload 的一项**。
          // 不跳过会把 `Scoped<Session>` 当第一个参数（实测 `dsh-session` 的 4 个事件全中）。
          // 之后的 `this` 也跳过——它在任何位置都不属 payload。
          const withoutThis = params.filter((param) => {
            const paramName =
              fieldText(fieldNode(param, "left") ?? param, "name") ??
              fieldText(fieldNode(param, "left") ?? param, "value");
            return paramName !== "this";
          });
          // **waterfall 去掉末尾的 `next`**：那是机制参数（监听者调它表示「照原样继续」），
          // 不是订阅方要传的东西。
          const kept = mode === "waterfall" ? withoutThis.slice(0, -1) : withoutThis;
          const parameters = kept
            .map((param) => textOf(file, param))
            .filter((text): text is string => text !== undefined);
          // 返回类型：`TSMethodSignature` 的 `returnType` 是 `TSTypeAnnotation`，取它的 `typeAnnotation`。
          const returnAnnotation = fieldNode(member, "returnType", "typeAnnotation");
          const returned =
            returnAnnotation === undefined
              ? "void"
              : (file.source
                  .slice(
                    typeof returnAnnotation["start"] === "number" ? returnAnnotation["start"] : 0,
                    typeof returnAnnotation["end"] === "number" ? returnAnnotation["end"] : 0,
                  )
                  .trim() || "void");
          found.push({ name, mode, parameters, returned });
        }
      }
    });
  }
  return found.sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * 事件名的 PascalCase（`tools/execute` → `ToolsExecute`）。
 *
 * **不做去复数**：`tools/execute` 的手写类是 `ToolExecute`（去了 s），但那是自然语言判断，
 * 生成器不猜——统一保留原词，差异化命名交给 `eventNames` 覆盖。
 * @param eventName - 上游事件名。
 * @returns 类名。
 */
export function eventClassOf(eventName: string): string {
  return eventName
    .split(/[/\-_.]/u)
    .filter((part) => part !== "")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}
/**
 * 校验 `_internal/events.ts` 里的 `super("<name>")` 名字**在上游 `interface Events` 里存在**。
 *
 * 为什么需要这条：事件名是**字符串**，拼错了编译期不报、运行时静默不触发——那是最难查的一类
 * 缺陷。上游的事件名集合是已知事实，能机械核对。
 * @param internalSource - `_internal/events.ts` 的源码。
 * @param upstreamNames - 上游声明过的事件名集合。
 * @returns 上游不存在的事件名（排序）。
 */
export function unknownEventNames(
  internalSource: string,
  upstreamNames: ReadonlySet<string>,
): string[] {
  const used = new Set<string>();
  // `super("tools/execute")` / `super('tools/execute')`。
  for (const match of internalSource.matchAll(/super\(\s*["\x27]([^"\x27]+)["\x27]\s*\)/gu)) {
    const name = match[1];
    if (name !== undefined) used.add(name);
  }
  return [...used].filter((name) => !upstreamNames.has(name)).sort();
}
