// 右侧面板的对外动作面（上游右栏行发布的服务：`ctx.sidebarRight`）。
//
// 为什么在框架 app：右侧栏是**应用框架的位**（与 `Layout` / `Theme` / `Slots` 同层），不是某个业务域的
// 概念——会话、工作区、技能、终端几个域的 UI 行都要装进去。
//
// 令牌是**抽象类**（不是 `InjectionToken`）：`name` 显式对齐上游服务名（`sidebarRight`），
// 实现只能 `extends` 这份契约，成员缺一个就编译不过。
//
// 面取上游**控制器**（`ctx.sidebarRight` 的运行期类型），不是窄接口 `ISidebarRight`：上游行实际按控制器面
// 用（`openTabIn` / `tabDomain` / `menuTabs` …），契约只列窄接口会让那些读法落空。
// 按红线④，控制器**自有**的公开成员一条不缺（含从不被我们调用、只给上游测试用的 `_undo` / `_redo`）；
// 覆盖完整性与签名由文件末尾的两条守卫钉住，不靠人记。
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/contract";
import type {
  SidebarRightController,
  SidebarRightSurfaceStore,
} from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/service.ts";

/** `ctx.sidebarRight` 的面：上游控制器。 */
export type SidebarRightFace = SidebarRightController;

/** `ctx.sidebarRight`：面见 {@link SidebarRightFace}。 */
@Injectable({ name: "sidebarRight" })
export abstract class SidebarRight {
  /** 当前在屏的会话（没有会话在屏时是 `undefined`）。 */
  abstract readonly mounted: SidebarRightFace["mounted"];

  /** 打开一个资源：占位、放置、露出右栏、记录导航。 */
  abstract readonly openResource: SidebarRightFace["openResource"];

  /** 按已注册的 tab 类型打开临时内容。 */
  abstract readonly openContent: SidebarRightFace["openContent"];

  /** 按页面类型打开。 */
  abstract readonly openTab: SidebarRightFace["openTab"];

  /** 关掉在屏会话的一个 tab。 */
  abstract readonly close: SidebarRightFace["close"];

  /** 藏一个 tab（收起浮动或折叠停靠列）。 */
  abstract readonly hide: SidebarRightFace["hide"];

  /** 当前面板的活动 tab。 */
  abstract readonly active: SidebarRightFace["active"];

  /** 面板是否展开。 */
  abstract readonly isExpanded: SidebarRightFace["isExpanded"];

  /** 折叠 / 展开（并聚焦活动停靠页）。 */
  abstract readonly toggleExpanded: SidebarRightFace["toggleExpanded"];

  /** 聚焦一个 tab 与它所在的页。 */
  abstract readonly focus: SidebarRightFace["focus"];

  /** 一个 tab 的「全部 / 右侧 / 能否关」（右键菜单按它算）。 */
  abstract readonly menuTabs: SidebarRightFace["menuTabs"];

  /**
   * 当前命令目标（上游 `commandTarget()`：焦点元素所属的 pane/tab）。
   *
   * **消费方是上游组件的注入面**，不是我们的调用点：`RightbarSeat` 的 `toggleFullscreen` 注入实现
   * 就是「先取它、再传进去」（`ui-sidebar-right/src/client/index.ts:227`）。所以别按
   * `rg` 在 `packages/` 的命中数决定它要不要在契约里。
   */
  abstract readonly commandTarget: SidebarRightFace["commandTarget"];

  /**
   * 全屏切换（上游 `toggleFullscreen(target)`：在 `push` 与 `fullscreen` 之间切 `layout.mode`）。
   *
   * 座位头部那颗「全屏」按钮走的就是它（注入面 `SidebarRightInjected.toggleFullscreen`）。
   */
  abstract readonly toggleFullscreen: SidebarRightFace["toggleFullscreen"];

  /** 分栏（上游 `split(paneId?)`；注入面 `splitPane` 走它）。 */
  abstract readonly split: SidebarRightFace["split"];

  /** 把停靠的 pane 浮成浮窗（上游 `float(tabId, rect?)`）。 */
  abstract readonly float: SidebarRightFace["float"];

  /** 把浮窗停回分栏（上游 `dock(paneId)`）。 */
  abstract readonly dock: SidebarRightFace["dock"];

  /** 某个会话最近一次「让 pane 发光」的请求（上游座位把它当动画源）。 */
  abstract readonly flashOf: SidebarRightFace["flashOf"];

  /** 按会话关一个 tab（右键菜单的关闭动作走它）。 */
  abstract readonly closeIn: SidebarRightFace["closeIn"];

  /** tab 域：每个 tab 记录的导航与生命周期（容器绑 `keyedHooks.tabNavigation` 读它）。 */
  abstract readonly tabDomain: SidebarRightFace["tabDomain"];

  /**
   * 某个会话已提交的 tab 记录（上游 `tabsIn(sessionId)`：provider 靠它恢复正文）。
   * @param sessionId - 已 adopt 过布局的会话。
   * @returns 它打开的记录；adopt 之前是空列表。
   */
  abstract readonly tabsIn: SidebarRightFace["tabsIn"];

  /**
   * 跨会话的 tab 元数据（上游 `openTabs`：座位看得见的、看不见的都算）。
   *
   * 上游在控制器构造期赋值，是个只读可观察源，不是方法。
   */
  abstract readonly openTabs: SidebarRightFace["openTabs"];

  /**
   * 注册某个 tab 类型的清理钩子（在显式移除之前跑；抛错则保留该 tab）。
   * @param kind - 该类型的所有者插件。
   * @param handler - 先把后台清理收尾、再允许移除的回调。
   * @returns 随 effect 撤销的注销函数。
   */
  abstract readonly registerCloseHandler: SidebarRightFace["registerCloseHandler"];

  /**
   * 在**指定会话**里打开一个资源（tab 自己的动作走这条，不落「在屏会话」）。
   * @param sessionId - 发起动作的 tab 所在会话。
   * @param address - `dsh-resource://<type>/…` 地址。
   * @param options - 放置方式、打开类型与导航参数。
   */
  abstract readonly openResourceIn: SidebarRightFace["openResourceIn"];

  /**
   * 在**指定会话**里按类型打开一个页面。
   * @param sessionId - 发起动作的 tab 所在会话。
   * @param kind - 页面类型的 kind。
   * @param options - 放置方式与该类型的导航参数。
   */
  abstract readonly openTabIn: SidebarRightFace["openTabIn"];

  /**
   * 按捕获的分栏目标打开（guide 的替换与浮窗放置规则）。
   * @param kind - 已注册的页面 kind。
   * @param target - 捕获到的活分栏与可选页面。
   */
  abstract readonly openTabFromTarget: SidebarRightFace["openTabFromTarget"];

  /**
   * 捕获持有当前 DOM 焦点的页面（焦点在右栏之外时不走布局历史）。
   * @param element - 显式输入目标（含嵌入 iframe）；默认取实时 document 焦点。
   * @returns 当前聚焦的页面身份；不在可见右栏页里就是 `undefined`。
   */
  abstract readonly focusedTarget: SidebarRightFace["focusedTarget"];

  /**
   * 判一个捕获目标现在还能不能关（不借用「最后选中的页面」）。
   * @param target - 捕获到的聚焦页面。
   * @returns 当前这页可移除、或它那个唯一 guide 分栏可收起。
   */
  abstract readonly canCloseTarget: SidebarRightFace["canCloseTarget"];

  /**
   * 关一个捕获的页面（走该资源的清理钩子；清理抛错则保留页面）。
   * @param target - 解析命令时捕获的页面。
   * @returns 已移除或已收起是 `closed`；没有页面是 `unavailable`；身份已变是 `stale`。
   */
  abstract readonly closeTarget: SidebarRightFace["closeTarget"];

  /**
   * 判一个捕获目标是否仍然成立（含重新打开的记录与期间发生的导航）。
   * @param target - 解析输入时捕获的身份。
   * @returns 在屏会话、分栏、tab 生命周期与导航是否都还对得上。
   */
  abstract readonly isTargetCurrent: SidebarRightFace["isTargetCurrent"];

  /**
   * 说明「分栏」为什么不可用（与 tab 条的分栏控件同一套几何与预算规则）。
   * @param target - 捕获到的命令或按钮目标。
   * @returns 可本地化的拦截判别符；能分栏时是 `undefined`。
   */
  abstract readonly splitBlock: SidebarRightFace["splitBlock"];

  /**
   * 把在屏会话的 surface 回退一个意图。
   *
   * 上游标注 `@internal`「Not part of the product: the sequence is an architectural fact with no
   * user-facing control yet. **Kept reachable for tests**」—— 它依然是公开 API：上游自己的 9 处测试在调
   * （`tests/service.client.spec.ts:340` 等），且判据只看「`keyof` 取不取得到」（上游声明里它没有
   * `private` 修饰，见 `service.d.ts:473`）。我们不调 ≠ 上游包不调，所以照红线④必须补进契约。
   */
  abstract readonly _undo: SidebarRightFace["_undo"];

  /**
   * 把在屏会话的 surface 前进一个意图。见 {@link SidebarRight._undo}（同上：`@internal` 但不是 private）。
   */
  abstract readonly _redo: SidebarRightFace["_redo"];
}

/**
 * 形状守卫：契约声明的每个成员都必须在上游面上（签名一致）。
 *
 * **为什么不 `implements`**：上游 `SidebarRightController` 是 cordis `Service` **类**（`tabs` / `host` / `adopted`
 * 等私有成员），`implements` 会报 TS2720；于是键与签名都交给下面两条 `AssertCoveredStrict`。
 *
 * 注意方向：把**契约**当上游传（`AssertCoveredStrict<SidebarRight, SidebarRightFace>`）——判的是
 * 「契约声明的每个成员都在 `SidebarRightController` 这个面上且签名能赋值」，也就是**我们多不多**。
 * 反方向（上游有、我们缺）是文件末尾的 `SidebarRightCovered`：控制器自有的公开成员已补齐，它是绿的。
 *
 * **改/删成员前要查四处**（这条是两次踩出来的）：
 * ① 我们的调用点（`rg`）；
 * ② **上游组件通过注入面消费的**（`RightbarSeat` 的 `SidebarRightInjected`：`splitPane` /
 *    `toggleFullscreen` / `commandTarget`）；
 * ③ 上游契约本身（`SidebarRightController`）；
 * ④ **上游组件的实现细节——它调我们的面时传了几个字段**。
 *
 * 只查 ① 的 `rg` 会漏掉 ②：`rg` 在 `packages/` 里零命中不等于没有消费方。
 * ④ 是另一种漏法：注入面签名对了，但**实现把某个参数写死**——`syncPresentation` 的
 * `layout.openRightbar(track, false)` 就是（上游传的是 `fullscreen`，于是「全屏」永远推不到布局层）。
 * 所以看上游实现时要连**调用点传的实参**一起读，不只看它调没调。
 *
 * 方向②（我们多、上游没有）：契约多出来的成员，在这里报出来（本行以上那段说明即这条判据的文字版）。
 *
 * 与方向①合起来才是红线④的完整判据：`SidebarRight` 是上游 `sidebarRight` 的投影，多一条成员
 * 就意味着 dsh 形态下（`inject` 拿到上游实例）那一条是 `undefined`，而类型上看不出来。
 * 我们自己的扩展面在 `SidebarRightSurfaces`，由 `SidebarRightRow` 桥接，不参与守卫。
 */
export type SidebarRightNoExtra = AssertTrue<AssertCoveredStrict<SidebarRight, SidebarRightFace>>;

/**
 * 方向①（上游有、我们缺）：上游控制器自有的公开成员有而契约没列的，在这里报出来；`never` 即全齐。
 *
 * 补齐时踩到的一条判据：**`keyof` 取得到就必须补**。`private` / `protected` 自动不进 `keyof`，那才是真正的
 * 排除依据；`@internal` 只说明「不是产品功能」，**不影响类型可见性**，不构成排除理由。
 * 照此 `_undo` / `_redo` 也补了：上游自己的 9 处测试在调（`tests/service.client.spec.ts:340` 等）。
 *
 * 撤掉它就等于「缺口存在但没人知道」——正是 `bindStoreScope` 那类事故的来路。
 */
export type SidebarRightCovered = AssertTrue<AssertCoveredStrict<SidebarRightFace, SidebarRight>>;

/**
 * **我们这层**的扩展面（不伪装成上游成员，所以不参与上面的守卫）。
 *
 * 容器要给 `rightbar.session` 声明 `store`，而那份实例必须是控制器 `adopt` 过的那一份；「按会话懒建并
 * 交给控制器 adopt」是本层的能力，上游控制器面里没有它。
 */
export interface SidebarRightSurfaces {
  /**
   * 某个会话的 surface（控制器 adopt 的那一份 store；第一次要就建出来并 adopt）。
   * @param sessionId - 会话 id。
   * @returns 该会话的 store 实例。
   */
  surfaceOf(sessionId: string): SidebarRightSurfaceStore | undefined;

  /**
   * 记下某个会话「停靠区够不够分栏」（上游 `createSidebarRightController` 返回的 `measure`）。
   *
   * 消费方是座位注入面的 `measureRoom`：上游座位测完调它，控制器据此让「分栏」在该禁用时不生效。
   * 不转发的话 `canSplitPane` 把「没测量过」当 `true`——窄栏时按钮可点、点了静默不生效。
   * @param sessionId - 会话 id。
   * @param canSplitPane - 该会话的判据：某个停靠 pane 放不放得下两格。
   */
  measureRoom(sessionId: string, canSplitPane: (paneId: string) => boolean): void;

  /**
   * 上报「视口窄到会自动全屏」（座位注入面的 `reportAutoFullscreen`）。
   *
   * 控制器真的读它：`toggleFullscreen` 用它判当前是不是已经全屏（上游 `service.ts:777` 的
   * `this.host.autoFullscreen()`）。不写它，那个判定永远按 `false` 走。
   * @param value - 座位这一帧算出来的自动全屏结论。
   */
  reportAutoFullscreen(value: boolean): void;
}

/**
 * 装配行注入的**完整契约**：上游段（`SidebarRight`）+ 本层段（`SidebarRightSurfaces`）。
 *
 * 两段分开写，让「哪些成员来自上游、哪些是本层新增」在类型上直接可读；实现类只能 `extends` 它。
 */
export abstract class SidebarRightRow extends SidebarRight implements SidebarRightSurfaces {
  /** 某个会话的 surface（见 {@link SidebarRightSurfaces.surfaceOf}）。 */
  abstract surfaceOf(sessionId: string): SidebarRightSurfaceStore | undefined;

  /** 记下某个会话的分栏判据（见 {@link SidebarRightSurfaces.measureRoom}）。 */
  abstract measureRoom(sessionId: string, canSplitPane: (paneId: string) => boolean): void;

  /** 上报自动全屏（见 {@link SidebarRightSurfaces.reportAutoFullscreen}）。 */
  abstract reportAutoFullscreen(value: boolean): void;
}
