// 「位置名只有运行期才知道」的一次注册：`@Slot` / `@SlotView` / `SlotViews.install` 走的就是这条路。
//
// 上游的 `register` / `registerFactory` 是**按 key 推断 props** 的类型面（7 个类型参数）：key 写死的地方
// 拿得到逐 key 的 props / children 校验，那是要保留的能力，所以投影契约上仍用上游那两个成员。
// 而这条路上位置名来自装饰器元数据或视图类——静态上根本没有 key 的类型。上游自己也是靠重载之外那条
// **实现签名**收的（`registry.ts:1268` 的 `register(options: ErasedOptions, component: unknown)`、
// `index.ts:1089` 的 `registerFactory(rawOptions: object, component: unknown)`）。
//
// 所以这里把「擦除面」**显式**写成本层的适配面，并在入口做形状校验：调用点因此不再需要 `as never`
// ——那个断言的实质就是「我知道运行期收的是擦除形状」，而这件事该由这一处适配写清、别处不再重复。
import type { SlotKind, SlotScope } from "@deepseek-ai/dsh-client-ui-slots/client";
import { isObjectLike } from "../shape.ts";
import type { SlotsSurface } from "./slots.contract.ts";

/**
 * 组件位的形状判据：**React 认的组件类型**。
 *
 * 两种都算：函数（函数组件 / 类组件）与「带 `$$typeof` symbol 的对象」（`memo` / `forwardRef` / `lazy`
 * 的产物——`session-rdb` 那两条消息动作就是 `memo(...)` 出来的）。别的（字符串、数字、null…）不是组件，
 * 注册进去只会在渲染期变成一句 React 报错，所以在入口就说清。
 * @param value - 组件位的值。
 * @returns 能不能当组件。
 */
function isComponentLike(value: unknown): boolean {
  if (typeof value === "function") return true;
  return isObjectLike(value) && typeof Reflect.get(value, "$$typeof") === "symbol";
}

/** 子位置声明的一行（`kind` 决定同位置能否有多个；`scope` 省略即 `root`）。 */
export interface SlotEntryChildSpec {
  readonly kind: SlotKind;
  readonly scope?: SlotScope | undefined;
}

/** 上游 `register` 的**擦除选项**：重载只服务静态推断，运行期收的就是这一份（`ErasedOptions`）。 */
export interface RuntimeSlotEntry {
  readonly name: string;
  readonly key?: string | undefined;
  readonly id?: string | undefined;
  readonly order?: number | undefined;
  readonly priority?: number | undefined;
  readonly children?: Record<string, SlotEntryChildSpec> | undefined;
  readonly inject?: ((...args: never[]) => unknown) | undefined;
  readonly locale?: string | undefined;
  readonly registrant?: string | undefined;
}

/** 上游 `register` / `registerFactory` 的擦除面（重载之外那条实现签名）。 */
interface RuntimeSlotRegistrar {
  register(entry: RuntimeSlotEntry, component: unknown): () => void;

  registerFactory(entry: object, component: unknown): () => void;
}

/**
 * 取本链注册表的**擦除面**。
 *
 * 只是把同一个对象按擦除签名看一次：`Slots` 的 `register` / `registerFactory` 就是上游那两个成员，
 * 运行期收的形状与这里的声明一致（见文件头的出处）。
 * @param slots - 本链的注册表。
 * @returns 擦除面。
 */
function erasedFaceOf(slots: SlotsSurface): RuntimeSlotRegistrar {
  return slots;
}

/**
 * 注册一个组件（位置名运行期才知道）。
 * @param slots - 本链的注册表（**必须是调用方 `ctx.slots` 属性读拿到的代理**，撤销归属靠它）。
 * @param entry - 擦除选项（名字运行期才知道）。
 * @param component - 组件（函数或类；上游只挂进记录，渲染期才实例化）。
 * @returns 撤销函数。
 * @throws 名字为空 / 组件不可调用。
 */
export function registerAtRuntime(
  slots: SlotsSurface,
  entry: RuntimeSlotEntry,
  component: unknown,
): () => void {
  if (typeof entry.name !== "string" || entry.name === "")
    throw new TypeError(`[slots] 位置名必须是非空字符串（拿到 ${typeof entry.name}）`);
  if (!isComponentLike(component))
    throw new TypeError(`[slots] 位置 "${entry.name}" 的组件不是 React 认的组件类型（拿到 ${typeof component}）`);
  return erasedFaceOf(slots).register(entry, component);
}

/**
 * 注册一个组件工厂（工厂名运行期才知道）。
 * @param slots - 本链的注册表。
 * @param entry - 擦除选项（`name` 与工厂声明同形，校验归上游）。
 * @param factory - 工厂组件。
 * @returns 撤销函数。
 * @throws 组件不可调用。
 */
export function registerFactoryAtRuntime(
  slots: SlotsSurface,
  entry: object,
  factory: unknown,
): () => void {
  if (!isComponentLike(factory))
    throw new TypeError(`[slots] 工厂不是 React 认的组件类型（拿到 ${typeof factory}）`);
  return erasedFaceOf(slots).registerFactory(entry, factory);
}