// 右栏的**抽象**（框架层）：动作面实现 + 每会话 surface，**不认识 sessions、不注册任何座位**。
//
// 内核用上游工厂造（`SidebarRightTabRegistry` + `createSidebarRightController` + 上游 store）；
// 座位（`rightbar` / `rightbar.session` / 角位按钮）归会话域——它们要绑 `sessions` 的 SessionReference。
//
// 命令要落到某个资源的 surface 上才有意义，所以「在屏资源」的 store 实例由这里懒建并交给控制器 `adopt`；
// 会话域通过契约的第二段（`SidebarRightSurfaces.surfaceOf`）拿到同一份实例。
//
// 「哪个槽位作用域决定在屏资源」是**行配置**（`configure(SidebarRightDefault, { onScreenScope })`）：
// 框架不认识具体域，装会话域的一方给 `session`。缺配置在构造期就抛——退化成「不绑在屏」的症状
// 是「右栏空着却不报错」，那正是排查了八轮的那个坑。
import type { SidebarRightController } from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/service.ts";
import { defaultSeed } from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/contract/seed.ts";
import { createSidebarRightStore } from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/stores.ts";
import type { PinResource } from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-domain.ts";
import {
  createSidebarRightController,
  type SidebarRightHost,
  type SidebarRightSurfaceStore,
} from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/service.ts";
import {
  de,
  en,
  es,
  fr,
  ja,
  pt,
  ru,
  zh,
} from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/locales.ts";
import { inject, Injectable, type OnDispose, type OnInit } from "@morlay/zephyr";
import { SlotScopes } from "../renderer/slot-scopes.contract.ts";
import { Slots } from "../renderer/slots.contract.ts";
import { ContextMenus } from "../context-menus/context-menus.contract.ts";
import { Locale } from "../locale/locale.contract.ts";
import { Resources } from "../resources/resources.contract.ts";
import { SidebarRight, SidebarRightRow } from "./sidebar-right.contract.ts";
import { SidebarRightTabsHandle } from "./sidebar-right-tabs-handle.contract.ts";

/**
 * surface 的 owner 键（**转发上游 `SessionKey` 语义**）。
 *
 * 名字里的「Session」属于上游控制器的面（`adopt` / `show` / `forget` / `tabsIn` 全收它），
 * 框架只是照抄这个键的类型；本层不解释它是哪种资源。
 */
export type SessionKey = Parameters<SidebarRightController["tabsIn"]>[0];

/**
 * 我们的 owner 键（**字符串**）是不是能当上游 `SessionKey` 用。
 *
 * 上游那个 brand 只是**类型层**防混用标记（`dsh-session/src/types.ts:21` 的 `Branded<'SessionId'>`：
 * `string` + 一个 unique symbol），运行期就是同一个字符串——没有可以校验的品牌位。上游自己在同一个边界上
 * 也是 `scopeKey as SessionId`（`sidebar-right/src/client/index.ts:213`）。所以本文件把「读作 owner 键、
 * 写作上游 id」这一层收在**这几个判据**里，判据本身是能查的：非空字符串。
 * @param value - owner 键（上游给的是 `string | undefined`）。
 * @returns 能不能当上游 id 用。
 */
function isSessionKey(value: unknown): value is SessionKey {
  return typeof value === "string" && value !== "";
}

/** 一个 tab 的 id（同上）。 */
type TabKey = Parameters<SidebarRightController["close"]>[0];

/** 本行字典的命名空间（与上游右栏行的 `sidebarRight` 分开：那套文案跟着那个行走）。 */
const NS = "rightbar";

/** 右栏自己的文案（容器与 guide 读；上游组件的文案在 `sidebarRight` 命名空间）。 */
const DICTS = {
  zh: {
    panel: "右侧面板",
    close: "关闭标签",
    empty: "没有打开的标签",
    unavailable: "这个标签的正文还没有注册",
    expand: "展开右侧面板",
    closeOthers: "关闭其它标签",
    closeRight: "关闭右侧标签",
    "guide.title": "右侧面板",
    "guide.empty": "还没有可用的标签：从左栏打开文件、终端或浏览器",
  },
  en: {
    panel: "Right panel",
    close: "Close tab",
    empty: "No open tabs",
    unavailable: "No body is registered for this tab",
    expand: "Expand right panel",
    closeOthers: "Close other tabs",
    closeRight: "Close tabs to the right",
    "guide.title": "Right panel",
    "guide.empty": "No tabs yet — open a file, terminal, or browser from the left column",
  },
};

/** 右栏的行配置（装配面用 `configure(SidebarRightDefault, { onScreenScope })` 给）。 */
export interface SidebarRightConfig {
  /** 决定「哪个资源在屏」的槽位作用域名（装会话域的一方给 `session`）。 */
  readonly onScreenScope?: string;
}

/** `ctx.sidebarRight` 的实现：上游控制器的转发面 + 每资源 surface。 */
@Injectable()
export class SidebarRightDefault extends SidebarRightRow implements OnInit, OnDispose {
  /**
   * 行配置的归一化：`configure(...)` 的 patch 要靠它落地（没有 `static Config` 时 feature 不生效）。
   *
   * **fail loud**：`onScreenScope` 是必填语义——缺它就只能「不绑在屏」，而那种降级在界面上的
   * 症状是「右栏空着、控制台干净」，所以这里直接抛，不带默认值。
   * @param input - 装配面给的补丁。
   * @returns 归一化后的配置。
   * @throws 没给 `onScreenScope`。
   */
  static Config(input?: SidebarRightConfig): { readonly onScreenScope: string } {
    const scope = input?.onScreenScope;
    if (scope === undefined || scope === "")
      throw new Error(
        "sidebarRight 缺 onScreenScope：装配面要写 configure(SidebarRightDefault, { onScreenScope })" +
          "（它决定哪个槽位作用域报「在屏」；不给就没有在屏资源，右栏会空着且不报错）",
      );
    return { onScreenScope: scope };
  }

  /**
   * @param rowConfig - 行配置（`static Config` 归一化后传进来）。
   */
  constructor(rowConfig?: SidebarRightConfig) {
    super();
    this.onScreenScope = SidebarRightDefault.Config(rowConfig).onScreenScope;
  }

  /** 决定「哪个资源在屏」的槽位作用域名（行配置给）。 */
  private readonly onScreenScope: string;
  /**
   * 内核句柄：控制器的第一个参数就是这份上游注册表实例（`createSidebarRightController(tabs, …)`）。
   *
   * **读句柄不读契约**：`SidebarRightTabs` 与上游 `sidebarRightTabs` 同名，dsh 形态下 `inject` 拿到的是
   * 上游实例，契约上多出来的 `face` 在那里是 `undefined`（红线④）。句柄是我们自己的契约（派生名
   * `zephyr-sidebar-right-tabs-handle`），只在这一形态的更上层装配提供——本行就是那一侧，所以必需注入。
   */
  private readonly tabs = inject(SidebarRightTabsHandle);

  /** 资源保留：一个 tab 在其 occurrence 存活期间钉住它打开的资源。 */
  private readonly resources = inject(Resources);

  /** 文案。 */
  private readonly locale = inject(Locale);

  /** 槽位注册表：声明 / 注册面（上游投影）。 */
  private readonly slots = inject(Slots);

  /**
   * 我们这层的 scope 适配台账（**可选**：dsh 形态下不存在）。
   *
   * 「哪个会话在屏」靠它读 session adapter；拿不到时 `mounted` 恒空（不崩）——那种形态下这一面由
   * 上游 `ui-session` 自己管，不需要我们报。
   */
  private readonly scopes = inject.optional(SlotScopes);

  /** session 作用域源的订阅（`mounted` 的唯一来源）。 */
  private adapterSubscription: (() => void) | undefined;

  /** `scope('session')` 变化的订阅（adapter 晚到 / 替换）。 */
  private scopeSubscription: (() => void) | undefined;

  /** 右键菜单：右栏 tab 的关 / 关其它 / 关右侧（同层能力，框架链默认就有）。 */
  private readonly contextMenus = inject(ContextMenus);

  /** 控制器工厂：`onInit` 才能建（它要往上游注册表登记、并持有会话 map）。 */
  private factory: ReturnType<typeof createSidebarRightController> | undefined;

  /** 每个会话的 store 句柄（上游那份：布局、历史、动作都在它上面）。 */
  private readonly store = createSidebarRightStore(() => defaultSeed(this.tabs.face));

  /** 已建出来的会话 surface（`adopt` 过的实例）。 */
  private readonly surfaces = new Map<string, SidebarRightSurfaceStore>();

  /** 每个会话的 adopt 撤销函数。 */
  private readonly releases = new Map<string, () => void>();

  /** 字典与菜单的撤销函数。 */
  private readonly disposers: (() => void)[] = [];

  /** 建控制器、注册字典与右键菜单（**不注册任何座位**：座位归会话域）。 */
  onInit(): void {
    this.factory = createSidebarRightController(this.tabs.face, this.pin, this.host);
    // `mounted` 的唯一来源：session 作用域源的当前绑定（上游由座位/控制器自己驱动，我们由这里驱动）。
    this.bindOnScreen();
    this.disposers.push(this.locale.register(NS, DICTS));
    // 上游那几个座位组件（`ExpandButton` / guide）读的是 `sidebarRight` 命名空间：整份搬过来。
    this.disposers.push(this.locale.register("sidebarRight", { zh, en, ja, es, fr, de, ru, pt }));
    this.registerContextMenu();
  }

  /**
   * 把「哪个会话在屏」报给控制器（`mounted` 从这里来）。
   *
   * 这是 `mounted` 的**唯一来源**：`3+4+2` 删掉旧视图源时它被一起删了，`ui-subagent` 的拖拽判空因此恒走空分支。
   * session 作用域源可能晚于本行就位，所以装配期先试一次、之后跟着它变化。
   */
  private bindOnScreen(): void {
    // 两个都要：订阅（adapter 晚到 / 切换时生效）+ 立刻同步一次（adapter 已在时不能漏）。
    // 只做一个的后果都踩过：只订阅 → 早装的 adapter 永不绑定；只同步 → 晚到的不生效。
    this.scopeSubscription = this.scopes?.onScopeChange(this.onScreenScope, () => {
      this.attachOnScreen();
    });
    this.attachOnScreen();
  }

  /** 拿当前在屏作用域的 adapter 并（重新）绑定它的 `current`，然后报一次在屏资源。 */
  private attachOnScreen(): void {
    // 类型已由 `Slots.scope()` 给出（不再需要 `as` 断言）：作用域名是 string。
    const adapter = this.scopes?.scopeOf(this.onScreenScope);
    if (adapter === undefined) return;
    this.adapterSubscription?.();
    this.adapterSubscription = adapter.current.subscribe(() => {
      this.showOnScreen();
    });
    this.showOnScreen();
  }

  /** 把 adapter 当前的 key 报给控制器（`mounted` 的唯一写入口）。 */
  private showOnScreen(): void {
    const adapter = this.scopes?.scopeOf(this.onScreenScope);
    const key = adapter?.current.getSnapshot().key;
    this.factory?.show(isSessionKey(key) ? key : undefined);
  }

  /** 上游控制器（`onInit` 之前读到就是装配顺序错误）。 */
  private get core(): SidebarRightController {
    if (this.factory === undefined)
      throw new Error("sidebarRight 未初始化：装配顺序错误（onInit 之前被调用）");
    return this.factory.controller;
  }

  /** 文案函数。 */
  private get t(): (key: string) => string {
    return this.locale.bind(NS);
  }

  /** 资源保留的实现：交给本仓的 `resources` 面。 */
  private readonly pin: PinResource = (address, signal) => {
    this.resources.pin(address, signal);
  };

  /** 座位上报的「视口窄到会自动全屏」（`reportAutoFullscreen` 写，`host.autoFullscreen()` 读）。 */
  private autoFullscreen = false;

  /**
   * 页面周边交给控制器的三件事：自动全屏按座位上报、聚焦保持交给浏览器默认。
   *
   * 上游用 `openWithPaneFocus` / `closeWithPaneFocus` 做 DOM 焦点连续性；我们这套座位不拆 pane，
   * 换页本来就把焦点交给新内容，所以直接执行操作。
   */
  private readonly host: SidebarRightHost = {
    // 控制器真的读它（上游 `service.ts:777` 的 `this.host.autoFullscreen()`）：写死 `false` 时
    // 「窄视口自动全屏」这条判定永远不成立。值由座位经 `reportAutoFullscreen` 上报。
    autoFullscreen: () => this.autoFullscreen,
    openWithFocus: (_sessionId, open) => {
      open();
    },
    closeWithFocus: (_sessionId, _paneId, close) => {
      close();
    },
  };

  /**
   * 某个资源的 surface：第一次要就建出来、交给控制器 adopt（命令才有落点）。
   *
   * 参数名沿用上游 `SessionKey` 的语义（见 {@link SessionKey}）：框架只把它当 owner 键透传。
   * @param sessionId - owner 键。
   * @returns 该资源的 store 实例（同一 owner 永远是同一个）。
   */
  surfaceOf(sessionId: string): SidebarRightSurfaceStore | undefined {
    const existing = this.surfaces.get(sessionId);
    if (existing !== undefined) return existing;
    const instance = this.store.create(sessionId) as SidebarRightSurfaceStore;
    this.attach(sessionId, instance);
    return instance;
  }

  /**
   * 记下一个会话的 surface 并交给控制器 adopt（幂等）。
   * @param sessionId - 会话 id。
   * @param instance - 该会话的 store 实例。
   */
  private attach(sessionId: string, instance: SidebarRightSurfaceStore): void {
    if (this.surfaces.has(sessionId)) return;
    this.surfaces.set(sessionId, instance);
    this.releases.set(sessionId, this.adopt(sessionId, instance));
  }

  /**
   * 把一个会话的 store 交给控制器（之后它的命令都落在这份 surface 上）。
   *
   * **只做上游那两件事**（`service.ts:115-129` 的 `adopt`：登记 + 订阅同步），**不报在屏**。
   * 报在屏的唯一入口是 {@link attachOnScreen}（走 `SlotScopes` 的 adapter `current`）。
   *
   * 为什么这条要钉住：`surfaceOf` 由渲染器在**渲染期**调（上游 `index.ts:207` 的
   * `store.create(scopeKey)` ← `scoped-slots.tsx` 的 `host.storeOf`）。在这里顺手 `show` 一次，
   * 等于在渲染期同步写 `mounted` 的源 → `RightbarRoot` 的 uSES 订阅者被通知，React 报
   * `Cannot update a component (RightbarRoot) while rendering a different component (SessionEntry)`。
   * @param sessionId - 会话 id。
   * @param instance - 该会话的 store 实例。
   * @returns 撤销函数。
   */
  private adopt(sessionId: string, instance: SidebarRightSurfaceStore): () => void {
    if (!isSessionKey(sessionId)) return () => {};
    return this.factory?.adopt(sessionId, instance) ?? (() => {});
  }

  /** 注册右栏 tab 的右键菜单：关 / 关其它 / 关右侧（「右侧」按记录顺序算）。 */
  private registerContextMenu(): void {
    this.disposers.push(
      this.contextMenus.register({
        id: "sidebar.close",
        target: "tab",
        order: 100,
        resolve: ({ sessionId, paneId, tab }) => {
          const scope = this.core.menuTabs(sessionId, paneId, tab.id);
          if (!scope.close && scope.all.length === 0) return [];
          const closeMany = (ids: readonly TabKey[]): void => {
            for (const id of ids) {
              if (this.core.menuTabs(sessionId, paneId, tab.id).all.includes(id))
                this.core.closeIn(sessionId, id);
            }
          };
          return [
            {
              id: "close",
              label: this.t("close"),
              disabled: !scope.close,
              run: () => {
                if (this.core.menuTabs(sessionId, paneId, tab.id).close)
                  this.core.closeIn(sessionId, tab.id);
              },
            },
            {
              id: "others",
              label: this.t("closeOthers"),
              disabled: scope.all.length === 0,
              run: () => {
                closeMany(scope.all);
              },
            },
            ...(scope.right.length === 0
              ? []
              : [
                  {
                    id: "right",
                    label: this.t("closeRight"),
                    run: () => {
                      closeMany(scope.right);
                    },
                  },
                ]),
          ];
        },
      }),
    );
  }

  /** 控制器（测试与装配排查用）。 */
  get controller(): SidebarRightController {
    return this.core;
  }

  get mounted(): SidebarRight["mounted"] {
    return this.core.mounted;
  }

  readonly openResource: SidebarRight["openResource"] = (address, options) => {
    this.core.openResource(address, options);
  };

  readonly openContent: SidebarRight["openContent"] = (kind, content, options) => {
    this.core.openContent(kind, content, options);
  };

  readonly openTab: SidebarRight["openTab"] = (kind, options) => {
    this.core.openTab(kind, options);
  };

  readonly close: SidebarRight["close"] = (tabId) => {
    this.core.close(tabId);
  };

  readonly hide: SidebarRight["hide"] = (tabId) => {
    this.core.hide(tabId);
  };

  readonly active: SidebarRight["active"] = () => this.core.active();

  readonly isExpanded: SidebarRight["isExpanded"] = () => this.core.isExpanded();

  readonly toggleExpanded: SidebarRight["toggleExpanded"] = () => {
    this.core.toggleExpanded();
  };

  readonly focus: SidebarRight["focus"] = (tabId) => {
    this.core.focus(tabId);
  };

  get tabDomain(): SidebarRightController["tabDomain"] {
    return this.core.tabDomain;
  }

  get openTabs(): SidebarRightController["openTabs"] {
    return this.core.openTabs;
  }

  get tabsIn(): SidebarRightController["tabsIn"] {
    return this.core.tabsIn.bind(this.core);
  }

  get closeIn(): SidebarRightController["closeIn"] {
    return this.core.closeIn.bind(this.core);
  }

  get openTabIn(): SidebarRightController["openTabIn"] {
    return this.core.openTabIn.bind(this.core);
  }

  get openResourceIn(): SidebarRightController["openResourceIn"] {
    return this.core.openResourceIn.bind(this.core);
  }

  get commandTarget(): SidebarRightController["commandTarget"] {
    return this.core.commandTarget.bind(this.core);
  }

  get openTabFromTarget(): SidebarRightController["openTabFromTarget"] {
    return this.core.openTabFromTarget.bind(this.core);
  }

  /** 捕获持有当前 DOM 焦点的页面（焦点在右栏外时返回 `undefined`）。 */
  get focusedTarget(): SidebarRightController["focusedTarget"] {
    return this.core.focusedTarget.bind(this.core);
  }

  /** 判捕获目标现在还能不能关。 */
  get canCloseTarget(): SidebarRightController["canCloseTarget"] {
    return this.core.canCloseTarget.bind(this.core);
  }

  /** 关一个捕获的页面（走资源清理钩子）。 */
  get closeTarget(): SidebarRightController["closeTarget"] {
    return this.core.closeTarget.bind(this.core);
  }

  /** 判捕获目标是否仍然成立（身份 + 导航 revision）。 */
  get isTargetCurrent(): SidebarRightController["isTargetCurrent"] {
    return this.core.isTargetCurrent.bind(this.core);
  }

  /** 说明「分栏」为什么不可用（`undefined` 表示可分）。 */
  get splitBlock(): SidebarRightController["splitBlock"] {
    return this.core.splitBlock.bind(this.core);
  }

  get registerCloseHandler(): SidebarRightController["registerCloseHandler"] {
    return this.core.registerCloseHandler.bind(this.core);
  }

  get menuTabs(): SidebarRightController["menuTabs"] {
    return this.core.menuTabs.bind(this.core);
  }

  /**
   * 全屏切换：**必须转发**，不能是 no-op。
   *
   * 上游 `RightbarSeat` 头部的「全屏」按钮走注入面 `toggleFullscreen`，注入实现是
   * 「`commandTarget()` 取目标 → `toggleFullscreen(target)`」(`ui-sidebar-right/src/client/index.ts:227`)。
   * 座位侧照那个形状调这里；这里只做转发。
   */
  get toggleFullscreen(): SidebarRightController["toggleFullscreen"] {
    return this.core.toggleFullscreen.bind(this.core);
  }

  /** 分栏（注入面 `splitPane` 走它）。 */
  get split(): SidebarRightController["split"] {
    return this.core.split.bind(this.core);
  }

  /** 浮窗（`float`）：把停靠的 pane 浮起来。 */
  get float(): SidebarRightController["float"] {
    return this.core.float.bind(this.core);
  }

  /** 停回分栏（`dock`）。 */
  get dock(): SidebarRightController["dock"] {
    return this.core.dock.bind(this.core);
  }

  /**
   * 记下某个会话「停靠区够不够分栏」：转发上游工厂的 `measure`（它写控制器的 rooms 表）。
   *
   * 消费方是座位注入面的 `measureRoom`；不转发时 `canSplitPane` 把「没测量过」当 `true`。
   * rooms 的清理随 `forget`（上游在撤销会话时 `rooms.delete`，我们的 `onDispose` 会调它）。
   * @param sessionId - 会话 id。
   * @param canSplitPane - 该会话的分栏判据。
   */
  measureRoom(sessionId: string, canSplitPane: (paneId: string) => boolean): void {
    if (!isSessionKey(sessionId)) return;
    this.factory?.measure(sessionId, canSplitPane);
  }

  /**
   * 上报「视口窄到会自动全屏」：写进 host 的读面（`host.autoFullscreen()` 返回它）。
   * @param value - 座位这一帧的结论。
   */
  reportAutoFullscreen(value: boolean): void {
    this.autoFullscreen = value;
  }

  get flashOf(): SidebarRightController["flashOf"] {
    return this.core.flashOf.bind(this.core);
  }

  /**
   * 回退一个意图（上游 `_undo`）。
   *
   * `@internal` 不是 `private`：上游 `.d.ts` 里它就在公开面上，只是「没有面向用户的控件」。
   */
  get _undo(): SidebarRightController["_undo"] {
    return this.core._undo.bind(this.core);
  }

  /** 前进一个意图（上游 `_redo`，同 {@link _undo}）。 */
  get _redo(): SidebarRightController["_redo"] {
    return this.core._redo.bind(this.core);
  }

  /** 卸载：撤菜单与字典，撤销 adopt，让控制器忘掉会话。 */
  onDispose(): void {
    this.scopeSubscription?.();
    this.scopeSubscription = undefined;
    this.adapterSubscription?.();
    this.adapterSubscription = undefined;
    this.factory?.show(undefined);
    for (const dispose of this.disposers.splice(0)) dispose();
    for (const release of this.releases.values()) release();
    this.releases.clear();
    for (const sessionId of this.surfaces.keys()) {
      if (isSessionKey(sessionId)) this.factory?.forget(sessionId);
    }
    this.surfaces.clear();
  }
}
