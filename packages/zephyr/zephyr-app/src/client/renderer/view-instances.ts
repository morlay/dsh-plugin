// 视图实例的**归属**：一次装配（一个 `Slots`）一张表，渲染期由 `UiRenderer.mount` 经上下文交给组件。
//
// 为什么不能挂在类上：类是模块级的，`@View` / `@SlotView` 的包装组件靠闭包里的类找实例；
// 挂类上以后，同进程里第二次装配会覆盖第一次挂上去的实例，第一次装配后续的渲染就读到别人的
// 组件、`inject` 的依赖与 `viewProps`（多窗口 / 多装配时最难查的那类 bug）。
// 表挂在**装配**上，渲染期从上下文取——组件签名不变，业务组件仍不读任何 context（这是渲染器的）。
import { createContext } from "react";

/** 一次装配里「视图类 → 实例」的表。 */
export type ViewInstanceTable = Map<object, object>;

const tables = new WeakMap<object, ViewInstanceTable>();

/**
 * 取某次装配的视图实例表（第一次取时建）。
 * @param assembly - 这次装配的标识（用 `Slots` 实例：一次装配恰好一份）。
 * @returns 该装配的表。
 */
export function viewInstancesOf(assembly: object): ViewInstanceTable {
  const existing = tables.get(assembly);
  if (existing !== undefined) return existing;
  const table: ViewInstanceTable = new Map();
  tables.set(assembly, table);
  return table;
}

/** 渲染期读表的上下文：`UiRenderer.mount` 按本 app 的表提供。 */
export const ViewInstanceScope = createContext<ViewInstanceTable | undefined>(undefined);

/**
 * 从表里取一个视图实例；没有就让「视图没被装配成 provider」在第一次渲染就暴露。
 * @param table - 本次装配的表（渲染期从上下文取，可能没有）。
 * @param key - 视图类。
 * @returns 已装配的实例。
 * @throws 类不在表里（没被装配成 provider，或渲染跑在装配之外）。
 */
export function viewInstanceIn(table: ViewInstanceTable | undefined, key: object): object {
  const instance = table?.get(key);
  if (instance !== undefined) return instance;
  const name = (key as { name?: string }).name ?? "<anonymous>";
  throw new Error(
    `[view] ${name} 不是装配好的 provider：检查它（或它的父类位置）是否在某个 provide(...) 的清单里`,
  );
}
