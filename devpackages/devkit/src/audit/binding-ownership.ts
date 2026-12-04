// **绑定归属判据**：`@RemoteGroup` 的参数对象里出现绑定字段时，该文件必须在 `src/endpoint/` 下。
//
// 为什么要有这条：契约是**两端共用面**，绑定（上游 typert 产物 / 我们自己编译的那份）只在契约上
// 有一个 home——入口服务读它（`RemoteGroupsDefault`）、客户端 `$mount` 也读它。写到宿主实现类或
// 适配行上是「写了却没人读」的静默失效：适配行的实例根本不进 `store`（`bootstrap.ts` 对 `kAdapted`
// 跳过 `reflect.provide`），入口服务遍历的正是 `store`。
//
// **为什么在 audit 而不在某个包的 `__tests__`**：它不测任何运行行为，只对全仓源码做结构检查——
// `devpackages/AGENTS.md` 判据③「能机械检查的规则必须做成工具」。而且它跨包（扫 `packages/**`），
// 跨包判据属于根汇总，不属于任何一个包。
//
// **解析用 AST 不用正则**：这套判据链上已有 `oxc-parser` 的扫描，别再引入第二种解析方式——
// 正则版（`@RemoteGroup\(\{([\s\S]{0,400}?)\}\)`）对多字段 / 换行 / 注释都会失配，那正是上一轮
// `support/remote-group-source.ts` 专门修掉的东西。
import { parse } from "oxc-parser";
import { isAstNode, propertyOf, stringOf } from "../shape.ts";

/** 一份待判的源文件。 */
export interface BindingSource {
  /** 仓库相对路径（`/` 分隔）。 */
  readonly file: string;
  /** 源码全文。 */
  readonly source: string;
}

/** 一处绑定的位置不对。 */
export interface MisplacedBinding {
  /** 仓库相对路径。 */
  readonly file: string;
  /** 命中的字段名（`TypertRemote` / `loadTypertRemote`）。 */
  readonly member: string;
}

/** 一次判定的结果。 */
export interface BindingOwnershipReport {
  /** 在 `src/endpoint/` 下真的声明了绑定的处数（判据自检：0 说明判据瞎了）。 */
  readonly contractBindings: number;
  /** 写在 `src/endpoint/` 之外的绑定。 */
  readonly violations: readonly MisplacedBinding[];
}

/**
 * 绑定的字段名（框架当前的 `RemoteGroupOptions`）。
 *
 * 只列**现行**名字：判据要跟字段名同步改，改名的过渡期由改名人负责（把这里一并改）。
 * 保留旧名会让「改名后仍然写在宿主行上」这种情况继续静默通过。
 */
const BINDING_MEMBERS: readonly string[] = ["TypertRemote", "loadTypertRemote"];

/**
 * 一个装饰器调用是不是 `@RemoteGroup(…)`。
 * @param decorator - 装饰器节点。
 * @returns 是则为 `true`。
 */
function isRemoteGroupDecorator(decorator: unknown): boolean {
  const expression = propertyOf(decorator, "expression");
  const callee = propertyOf(expression, "callee");
  return stringOf(callee, "name") === "RemoteGroup";
}

/**
 * 一个 `@RemoteGroup(…)` 参数对象里出现了哪些绑定字段。
 * @param decorator - 装饰器节点。
 * @returns 命中的字段名（可能多个）。
 */
function bindingMembersIn(decorator: unknown): string[] {
  const expression = propertyOf(decorator, "expression");
  const args = propertyOf(expression, "arguments");
  const options = Array.isArray(args) ? args[0] : undefined;
  const properties = propertyOf(options, "properties");
  if (!Array.isArray(properties)) return [];
  const found: string[] = [];
  for (const property of properties) {
    const key = propertyOf(property, "key");
    const name = stringOf(key, "name") ?? stringOf(key, "value") ?? "";
    if (BINDING_MEMBERS.includes(name)) found.push(name);
  }
  return found;
}

/**
 * 判「绑定只在 `src/endpoint/` 的契约上声明」。
 * @param sources - 待判的源文件。
 * @returns 契约上的绑定处数与写错地方的那些。
 */
export async function findBindingOwnershipViolations(
  sources: readonly BindingSource[],
): Promise<BindingOwnershipReport> {
  const violations: MisplacedBinding[] = [];
  let contractBindings = 0;
  for (const { file, source } of sources) {
    if (!source.includes("@RemoteGroup")) continue;
    const inContract = /(^|[\\/])src[\\/]endpoint[\\/]/u.test(file);
    const { program } = await parse(file, source);
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      if (!isAstNode(node)) return;
      // 装饰器挂在类声明上；只走有 decorators 的节点。
      const decorators = propertyOf(node, "decorators");
      if (Array.isArray(decorators)) {
        for (const decorator of decorators) {
          if (!isRemoteGroupDecorator(decorator)) continue;
          for (const member of bindingMembersIn(decorator)) {
            if (inContract) contractBindings += 1;
            else violations.push({ file, member });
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
  return { contractBindings, violations: violations.sort((l, r) => l.file.localeCompare(r.file)) };
}
