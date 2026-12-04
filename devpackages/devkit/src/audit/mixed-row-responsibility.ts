// **混合职责判据**：一个类的 `onInit` 里同时做「装上游插件」与「登记端点描述」就是混写。
//
// 为什么这条比文件名判据更本质：文件名只判「住哪」，而这件事判的是「**它同时是两件事**」。
// 用户指出的 `dsh-shell/src/terminal.service.ts` 正是这个形状——
//
// ```ts
// override async onInit(ctx: Context): Promise<void> {
//   await this.mount(ctx);                                  // host service：装上游插件
//   this.typert.remotes.register(TERMINAL_REMOTE);          // api：登记端点描述
// }
// ```
//
// 两件事的生命周期不同：装上游插件是**能力**（谁都能用），登记端点描述是**wire 面**（浏览器能调什么）。
// 混在一个类里之后，「这个域对外暴露了哪些端点」就不再有一处可读的答案，而拆开时也找不到干净的接缝。
// 规范口径见 `.agents/standards/how-to-write.md` 的「域包的三层」：`server/` 是 host 侧实现，wire 面是端点那一层的事。
import { parse } from "oxc-parser";
import { isAstNode, propertyOf, stringOf } from "../shape.ts";

/** 一份待判的源文件。 */
export interface MixedSource {
  /** 仓库相对路径（`/` 分隔）。 */
  readonly file: string;
  /** 源码全文。 */
  readonly source: string;
}

/** 一处混写。 */
export interface MixedRowViolation {
  /** 仓库相对路径。 */
  readonly file: string;
  /** 类的名字。 */
  readonly className: string;
  /** 这个 `onInit` 里出现的两类动作（报告要能直接看出混了什么）。 */
  readonly actions: readonly string[];
}

/** 一次判定的结果。 */
export interface MixedRowReport {
  /** 真的被判的类数（有 `onInit` 的那些）。 */
  readonly classes: number;
  readonly violations: readonly MixedRowViolation[];
}

/** 装上游插件的调用（宿主能力）。 */
const MOUNT_CALLS: readonly string[] = ["mount"];

/** 登记端点描述的调用（wire 面）。 */
const WIRE_REGISTERS: readonly string[] = ["register", "registerRemoteGroup"];

/**
 * 一个 `onInit` 里出现了哪几类动作。
 *
 * 只认**方法体里真的被调**的那几个名字：`this.mount(...)` / `this.typert.remotes.register(...)` /
 * `registerRemoteGroup(...)`。注释里提到它们不算——AST 里没有注释节点，所以这条天然成立。
 * @param onInit - `onInit` 的方法节点。
 * @returns `mount` 与 `wire` 两类各自出现过没有。
 */
function actionsIn(onInit: unknown): { readonly mount: boolean; readonly wire: boolean } {
  let mount = false;
  let wire = false;
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!isAstNode(node)) return;
    if (node.type === "CallExpression") {
      const callee = propertyOf(node, "callee");
      const direct = stringOf(callee, "name") ?? "";
      const member = stringOf(propertyOf(callee, "property"), "name") ?? "";
      // `this.mount(...)` / `self.mount(...)`：成员名是 mount，且不是 `remotes.register` 那条链。
      if (MOUNT_CALLS.includes(member) || MOUNT_CALLS.includes(direct)) mount = true;
      // `registerRemoteGroup(...)` 与 `<…>.remotes.register(...)`：后者看接收者的成员名。
      if (direct === "registerRemoteGroup") wire = true;
      const receiver = propertyOf(callee, "object");
      const receiverMember = stringOf(propertyOf(receiver, "property"), "name") ?? "";
      if (member === "register" && receiverMember === "remotes") wire = true;
      void WIRE_REGISTERS;
    }
    if (node.type === "MethodDefinition" || node.type === "PropertyDefinition") {
      // 嵌套类/对象字面量里的同名方法不算：只走这一层的 key。
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "type" || key === "parent") continue;
      visit(value);
    }
  };
  visit(onInit);
  return { mount, wire };
}

/**
 * 一个类声明的 `onInit` 方法节点（没有就是 `undefined`）。
 * @param body - 类体节点。
 * @returns `onInit` 的值节点。
 */
function onInitOf(body: unknown): unknown {
  const members = propertyOf(body, "body");
  if (!Array.isArray(members)) return undefined;
  for (const member of members) {
    const key = propertyOf(member, "key");
    const name = stringOf(key, "name") ?? stringOf(key, "value") ?? "";
    if (name === "onInit") return propertyOf(member, "value");
  }
  return undefined;
}

/**
 * 判「装上游插件 + 登记端点描述」混在同一个 `onInit` 里。
 * @param sources - 待判的源文件。
 * @returns 判了多少个类，以及混写的那些。
 */
export async function findMixedRowViolations(
  sources: readonly MixedSource[],
): Promise<MixedRowReport> {
  const violations: MixedRowViolation[] = [];
  let classes = 0;
  for (const { file, source } of sources) {
    const { program } = await parse(file, source);
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      if (!isAstNode(node)) return;
      if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
        const className = stringOf(propertyOf(node, "id"), "name") ?? "(匿名类)";
        const onInit = onInitOf(propertyOf(node, "body"));
        if (onInit !== undefined) {
          classes += 1;
          const actions = actionsIn(onInit);
          if (actions.mount && actions.wire) {
            violations.push({
              file,
              className,
              actions: [actionLabel(actions.mount, "装上游插件（`this.mount(...)`）"), actionLabel(actions.wire, "登记端点描述（`typert.remotes.register(...)` / `registerRemoteGroup(...)`）")].filter((label) => label !== ""),
            });
          }
        }
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === "type" || key === "parent") continue;
        visit(value);
      }
    };
    visit(program);
  }
  return { classes, violations };
}

/**
 * 动作标签（出现了就给它的说明，没出现给空串）。
 * @param present - 这一类出现过没有。
 * @param label - 说明文案。
 * @returns 说明或空串。
 */
function actionLabel(present: boolean, label: string): string {
  return present ? label : "";
}
