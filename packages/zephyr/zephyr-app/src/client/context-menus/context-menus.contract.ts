// 上下文菜单契约：上游 `ui-context-menu` 注册的 `contextMenus` 服务面。
//
// home 放在框架层（与 `Layout` / `Locale` / `Shortcuts` 一样）：提供方在 `@morlay/dsh-workspace/ui`、
// 消费方在 `@morlay/dsh-conversation/ui`，两边都不该把对方的 index 拖进来（那会成环，装饰器参数里的
// `ContextMenus` 就成了 TDZ：`Cannot access 'ContextMenus' before initialization`）。
//
// 为什么要契约：`ui-workspace` 的行内菜单用**结构化接口**（`ctx.contextMenus.register`），
// 而那个服务是上游在自己的行里 `ctx.provide('contextMenus', …)` 注册的。装配层看不到这条依赖，
// 拓扑排序就会把 `ui-workspace` 排到菜单行前面——`contextMenus` 是 `undefined`，
// 上游的严格读直接抛 `cannot get property "contextMenus" without inject`。
// 立一份契约，两边都 `inject` 它，顺序由装配器保证。
import type { ContextMenus as UpstreamContextMenus } from "@deepseek-ai/dsh-client-ui-context-menu/client";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/contract";

/** 上游其余成员（本仓只用到注册与打开，但契约必须列全：少一条，上游用到时读到 `undefined`）。 */
type Upstream = UpstreamContextMenus;

@Injectable({ name: "contextMenus" })
export abstract class ContextMenus {
  /** 注册一个可被菜单展示的对象类型。 */
  abstract readonly register: Upstream["register"];

  /** 打开某个对象的菜单。 */
  abstract readonly open: Upstream["open"];

  /** 关闭当前菜单。 */
  abstract readonly close: Upstream["close"];

  /** 提示条（菜单里的轻量反馈）。 */
  abstract readonly notify: Upstream["notify"];

  /** 当前打开菜单的目标（上游座位用它判断「菜单开着」）。 */
  abstract readonly active: Upstream["active"];

  /** 有贡献者的对象类型清单（注册/撤销时同步刷新，不解析动作）。 */
  abstract readonly registeredKinds: Upstream["registeredKinds"];

  /** 开着菜单的那个触发控件（alpha.3 新增：手势与按钮认同一个 opener）。 */
  abstract readonly opener: Upstream["opener"];

  /** 不开共享弹窗、直接解析一个内嵌菜单。 */
  abstract readonly resolve: Upstream["resolve"];
}

/** 方向①（上游有、我们缺）：缺的成员在这里报出来。 */
export type ContextMenusCovered = AssertTrue<AssertCoveredStrict<Upstream, ContextMenus>>;

/** 方向②（我们多、上游没有）：多出来的成员在这里报出来。 */
export type ContextMenusNoExtra = AssertTrue<AssertCoveredStrict<ContextMenus, Upstream>>;
