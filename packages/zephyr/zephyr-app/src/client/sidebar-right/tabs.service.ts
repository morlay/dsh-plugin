// 右栏的 **tab 类型注册表**实现：直接用上游那份（`SidebarRightTabRegistry`）。
//
// 上游的注册表是内部件、没从 `/client` 导出，但语义（kind 占位、band 压制、地址 glob 排序、guide 条目）
// 不是我们该抄的——抄一遍就是第二份内核。deep import 上游 src 的先例见
// `client/resources/resources.service.ts` 与 `dsh-client-ui-workspace/src/client/tree.ts`。
import {
  SidebarRightTabRegistry,
  type SidebarRightTabDefinition,
} from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts";
import { inject, Injectable, type Context, type OnInit } from "@morlay/zephyr";
import { SidebarRightTabsHandle } from "./sidebar-right-tabs-handle.contract.ts";
import { SidebarRightTabs } from "./sidebar-right-tabs.contract.ts";

/** `ctx.sidebarRightTabs` 的实现：包一份上游注册表（注册的生命周期跟着本行的 `ctx`）。 */
@Injectable()
export class SidebarRightTabsDefault extends SidebarRightTabs implements OnInit {
  /** 上游注册表：`onInit` 拿到 ctx 之后才建（它的 `register` 要往本行挂 effect）。 */
  private instance: SidebarRightTabRegistry | undefined;

  /**
   * 建注册表。
   * @param ctx - 本行的上下文（注册项的效果挂在这里）。
   */
  onInit(ctx: Context): void {
    this.instance = new SidebarRightTabRegistry(ctx);
  }

  /**
   * 内核实例（**实现类自己的**成员，不在 `SidebarRightTabs` 契约上：那是上游投影，多一条就是红线④违规）。
   *
   * 取实例的正门是 {@link SidebarRightTabsHandleDefault}（`SidebarRightTabsHandle` 契约）：**它读这里**，
   * 于是「注册走契约、造控制器走句柄」拿到的是同一份对象。
   * @returns 上游注册表实例。
   */
  get face(): SidebarRightTabRegistry {
    if (this.instance === undefined) {
      throw new Error("sidebarRightTabs 未初始化：装配顺序错误（onInit 之前被调用）");
    }
    return this.instance;
  }

  /**
   * 注册一条 tab 类型（上游语义原样转发）。
   * @param definition - 类型定义。
   * @returns 注销函数。
   */
  register(definition: Parameters<SidebarRightTabs["register"]>[0]): () => void {
    return this.face.register(definition);
  }

  /**
   * 当前生效的类型清单。
   * @returns 上游注册表的稳定引用。
   */
  entries(): readonly SidebarRightTabDefinition[] {
    return this.face.entries();
  }

  /**
   * 订阅清单变化。
   * @param listener - 变化回调。
   * @returns 退订函数。
   */
  subscribe(listener: () => void): () => void {
    return this.face.subscribe(listener);
  }

  /**
   * 某个种类当前生效的类型。
   * @param kind - 类型判别符。
   * @returns 该种类的定义。
   */
  get(kind: string): SidebarRightTabDefinition | undefined {
    return this.face.get(kind);
  }

  /**
   * 所有生效类型的 guide 条目。
   * @returns 上游注册表的稳定引用。
   */
  guide(): ReturnType<SidebarRightTabRegistry["guide"]> {
    return this.face.guide();
  }

  /**
   * 会打开该地址的所有类型，最合适的在前。
   * @param address - 想打开的地址。
   * @returns 排好序的类型。
   */
  candidates(address: string): ReturnType<SidebarRightTabRegistry["candidates"]> {
    return this.face.candidates(address);
  }

  /**
   * 决定哪个类型打开该地址、以什么身份打开。
   * @param address - 想打开的地址。
   * @param kind - 点名的类型，覆盖排序。
   * @returns 认领的类型与要打开的记录。
   */
  claim(address: string, kind?: string): ReturnType<SidebarRightTabRegistry["claim"]> {
    return kind === undefined ? this.face.claim(address) : this.face.claim(address, kind);
  }
}

/**
 * `SidebarRightTabsHandle` 的实现（适配层）：把**同一份**上游注册表实例交给取实例的那一侧。
 *
 * 为什么读 `SidebarRightTabsDefault` 而不是契约：契约是上游 `sidebarRightTabs` 的投影，红线④不许它
 * 带 `face`。实例只有实现类自己有，所以这里按**实现类**注入（同一令牌，类型不同；仓内先例见
 * `dsh-shell` 的 `inject(WebTerminalsDefault)`）。identity 因此天然一致——不是第二份注册表。
 */
@Injectable()
export class SidebarRightTabsHandleDefault extends SidebarRightTabsHandle {
  private readonly tabs = inject(SidebarRightTabsDefault);

  /**
   * 内核实例（与 `SidebarRightTabs` 的注册面是同一个对象）。
   *
   * 未初始化时由 `SidebarRightTabsDefault.face` 抛（装配顺序错误），这里不另造一套文案。
   */
  get face(): SidebarRightTabRegistry {
    return this.tabs.face;
  }
}
