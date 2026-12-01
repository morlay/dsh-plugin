// 视图实例的**归属与传递**：一次装配（一个 `Slots`）一张表，渲染期由上游渲染器经 **inject face 的 props** 交给组件。
//
// 为什么不能挂在类上：类是模块级的，`@View` / `@SlotView` 的包装组件靠闭包里 的类找实例；挂类上以后，
// 同进程里第二次装配会覆盖第一次挂上去的实例，第一次装配后续的渲染就读到别人的组件、`inject` 的依赖与
// `viewProps`（多窗口 / 多装配时最难查的那类 bug）。表挂在**装配**上。
//
// 为什么**不能只靠 React context**（这条是真机踩出来的）：视图要能被渲染，前提是「渲染器愿意给我们一条
// 通往装配实例的通道」。我们的 `UiRendererDefault.mount` 可以包一层 `ViewInstanceScope.Provider`，
// 但 dsh 形态下渲染树由**上游 `ui-renderer` 行**建（`vendor/…/ui-renderer/src/client/index.ts:55-62` →
// `renderer.ts:73` 的 `mountApp(container, buildRenderApp({ ctx }))`），我们的 Provider 根本不存在——
// 于是 `useContext` 拿到 `undefined`，真机报「`SessionModeSeatView` 不是装配好的 provider」。
//
// 上游唯一**稳定**的通道是注册项的 `inject` face：它的返回值会被原样撒成组件 props
// （`scoped-slots.tsx:172-185` 的 `runInject` → `renderEntry` 的 `{...injected}`）。所以注册时把实例放进
// inject face，组件从 props 取——**谁挂的渲染器都一样**。context 仅作为我们自己 `mount` 的便利副本保留，
// 不再是唯一来源。
import { createContext } from "react";

/** 一次装配里「视图类 → 实例」的表。 */
export type ViewInstanceTable = Map<object, object>;

/** 视图实例进组件 props 的键（inject face 的返回值里放这一个键）。 */
export const VIEW_INSTANCE_PROP = "__zephyrSlotView";

const tables = new WeakMap<object, ViewInstanceTable>();

/**
 * 取某次装配的视图实例表（第一次取时建）。
 *
 * ⚠️ 只在**装配期**用（装配式登记 / 诊断）。渲染期的表来自 inject face 的 props，不从这里取——
 * 渲染期没有「这是哪次装配」的信息，硬取只能取错。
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

/**
 * 注册项要带给包装组件的 inject face：把**这一个**实例交出去。
 *
 * 上游把这个函数的返回值原样撒成组件 props（`scoped-slots.tsx:172-185`），所以组件在**任何**渲染器下都
 * 拿得到自己的实例。这是视图能跑在上游渲染器上的**唯一**稳定通道。
 * @param instance - 本视图的装配实例。
 * @returns inject face（一个键：{@link VIEW_INSTANCE_PROP}）。
 */
export function viewInstanceFace(instance: object): Record<string, unknown> {
  return { [VIEW_INSTANCE_PROP]: instance };
}

/**
 * 渲染期读表的上下文：**仅** `UiRendererDefault.mount` 提供，作为 inject face 之外的便利副本。
 *
 * 它不是唯一来源：上游渲染器直接渲染时这个 context 是空的，包装组件必须能从 props 拿到实例。
 */
export const ViewInstanceScope = createContext<ViewInstanceTable | undefined>(undefined);

/**
 * 从 props 里取这一个视图的实例；没有就抛（**不静默返回空**：那正是这次进真机的原因）。
 * @param props - 组件收到的 props（inject face 的返回值被撒进来后的那一份）。
 * @param key - 视图类（只用于错误文案）。
 * @returns 已装配的实例。
 * @throws props 里没有实例（注册时没带 inject face）。
 */
export function viewInstanceFromProps(props: unknown, key: object): object {
  const instance = (props as Record<string, unknown> | null | undefined)?.[VIEW_INSTANCE_PROP];
  if (instance !== undefined && instance !== null) return instance as object;
  throw new Error(
    `[view] ${nameOf(key)} 的注册项没带视图实例（inject face 缺 ${VIEW_INSTANCE_PROP}）：` +
      "检查它是不是经 @SlotView / @View / SlotViews.install 注册的",
  );
}

/**
 * 从表里取一个视图实例（**仅** context 便利通道用）。
 * @param table - 本次装配的表（可能没有）。
 * @param key - 视图类。
 * @returns 已装配的实例。
 * @throws 类不在表里（没被装配成 provider，或渲染跑在装配之外）。
 */
export function viewInstanceIn(table: ViewInstanceTable | undefined, key: object): object {
  const instance = table?.get(key);
  if (instance !== undefined) return instance;
  throw new Error(
    `[view] ${nameOf(key)} 不是装配好的 provider：检查它（或它的父类位置）是否在某个 provide(...) 的清单里`,
  );
}

/** 类名（错误文案用）。 */
function nameOf(key: object): string {
  return (key as { name?: string }).name ?? "<anonymous>";
}
