// 右栏 tab 类型注册表的**内核句柄**：框架层红线④的「另立独立 `@Injectable`，由适配层桥接」。
//
// 为什么不在 `SidebarRightTabs` 上：那个契约与上游 `sidebarRightTabs` 同名，dsh 形态下 `inject` 拿到的
// 是**上游注册表实例**，我们多加的成员在那里就是 `undefined` —— 类型上看不出来，真机上才炸
// （`registerDynamic is not a function` 同一个形态）。而「右栏控制器要拿同一份内核实例去造」这个需求是真的
// （`createSidebarRightController(tabs, …)` / `createSidebarRightStore(() => defaultSeed(tabs))`），
// 所以它独立成一个契约，不带上游名。
//
// ⚠️ **dsh 形态下本契约不存在**（那一形态装的是上游行，内核实例就是 `sidebarRightTabs` 本身）。
// 消费方一律 `inject.optional(SidebarRightTabsHandle)` 并自带 absent 分支——「拿不到」不是错误，是常态。
import type { SidebarRightTabRegistry } from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts";
import { Injectable } from "@morlay/zephyr";

/** 内核句柄：右栏 tab 类型注册表的实例本身（我们这层的取实例入口）。 */
@Injectable()
export abstract class SidebarRightTabsHandle {
  /**
   * 内核实例（上游 `SidebarRightTabRegistry`）：右栏控制器与每会话 store 都拿它造。
   *
   * 与 `SidebarRightTabs` 的注册面是**同一个对象**：注册走那边、造控制器走这边，identity 必须一致
   * （两份实例的症状是「类型注册了，面板只看到空的」）。
   */
  abstract readonly face: SidebarRightTabRegistry;
}
