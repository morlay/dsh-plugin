// 右侧面板的 tab 类型注册表（上游右栏行在 apply 里 `ctx.reflect.provide('sidebarRightTabs', …)`）。
//
// 它是**跨行共享注册表**：`ui-sidebar-documentpreview` / `ui-sidebar-terminal` / `ui-sidebar-files` 的行
// 都按类型拿同一份实例。令牌是抽象类并且 `name` 显式对齐上游注册名（`sidebarRightTabs`）：
// 名字只用于对齐上游服务的注册名，读法只有一种——`inject(SidebarRightTabs)`。
//
// 面就是上游那份：内核（kind 占位、band 压制、地址 glob 排序、guide 条目）不重写，实现直接包它
// （deep import 上游 src，仓内先例见 `client/resources/resources.service.ts`）。
import type {
  SidebarRightTabDefinition,
  SidebarRightTabRegistry,
} from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/contract";

/**
 * tab **类型**注册表的令牌面。
 *
 * 正文的注册走另一段（`sidebar.right.pane.tab` 的 keyed 座位），两段用同一个 `id`/key 配对。
 */
@Injectable({ name: "sidebarRightTabs" })
export abstract class SidebarRightTabs {
  /**
   * 注册一条 tab 类型（上游语义：同 kind 的 band 压制、id 唯一、返回注销函数）。
   * @param definition - 类型定义（`id` / `kind` / `title` / `patterns` / …）。
   * @returns 注销函数。
   */
  abstract register(definition: SidebarRightTabDefinition): () => void;

  /**
   * 当前生效的类型清单（按注册顺序，引用稳定）。
   * @returns 每条类型的完整定义。
   */
  abstract entries(): readonly SidebarRightTabDefinition[];

  /**
   * 订阅清单变化（面板的标签条读它）。
   * @param listener - 变化回调。
   * @returns 退订函数。
   */
  abstract subscribe(listener: () => void): () => void;

  /**
   * 每个种类当前生效的类型（`kind` → 定义；没注册过就是 `undefined`）。
   * @param kind - 类型判别符。
   * @returns 该种类的定义。
   */
  abstract get(kind: string): SidebarRightTabDefinition | undefined;

  /**
   * 所有生效类型的 guide 条目（按 `order`，每条自带它开哪个 kind）。
   * @returns 引用稳定的条目。
   */
  abstract guide(): ReturnType<SidebarRightTabRegistry["guide"]>;

  /**
   * 会打开该地址的所有类型，最合适的在前（band → 匹配模式长度 → 注册顺序）。
   * @param address - 调用方想打开的地址。
   * @returns 排好序的类型；没人认得就是空。
   */
  abstract candidates(address: string): ReturnType<SidebarRightTabRegistry["candidates"]>;

  /**
   * 决定哪个类型打开该地址、以什么身份打开（没人认得出会抛，那是接线错不是用户错）。
   * @param address - 调用方想打开的地址。
   * @param kind - 调用方点名的类型，覆盖排序。
   * @returns 认领的类型与要打开的记录。
   */
  abstract claim(address: string, kind?: string): ReturnType<SidebarRightTabRegistry["claim"]>;
}

/** 令牌的实例面（消费方按这个名字写类型时的入口）。 */
export type SidebarRightTabsFace = SidebarRightTabs;

/**
 * 方向①（上游有、我们缺）：上游 `SidebarRightTabRegistry` 有而令牌没列的成员，在这里报出来。
 *
 * 面取上游**注册表类**（`ctx.sidebarRightTabs` 的运行期类型），不是窄接口。
 */
export type SidebarRightTabsCovered = AssertTrue<
  AssertCoveredStrict<SidebarRightTabRegistry, SidebarRightTabs>
>;

/**
 * 方向②（我们多、上游没有）：令牌多出来的成员，在这里报出来；`true` 即与上游面等宽。
 *
 * 原本红在这里的是 `face`（本层的取实例入口，上游注册表自己没有）。按红线④它不是删掉就完，
 * 而是**另立契约**：见 `sidebar-right-tabs-handle.contract.ts` 的 `SidebarRightTabsHandle`，
 * 由 `tabs.service.ts` 那个实现桥接同一份实例。
 */
export type SidebarRightTabsNoExtra = AssertTrue<
  AssertCoveredStrict<SidebarRightTabs, SidebarRightTabRegistry>
>;
