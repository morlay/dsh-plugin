// `@SlotProvider` / `@SlotView`：按 Angular 的组件模型组织 slot 贡献。
//
// - `@SlotProvider({ name, multi, scope })` 声明**一个位置**（抽象类，`name` 兼容上游的 slot 名）；
// - `@SlotView()` 标记 `extends <位置>` 的视图类，实现 `render()`；
// - **位置由类型决定**（`extends XSlot`），没有手写 slot 字符串；视图只实现 `render()`，不碰 `slots` 服务。
import type { SlotMap, SlotScope } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { ComponentType, ReactNode } from "react";
import { inject, Injectable, type Context, type OnInit } from "@morlay/zephyr";
import {
  classNameOf,
  constructorNameOf,
  inheritedPropertyOf,
  isObjectLike,
  isRecord,
  propertyOf,
} from "../shape.ts";
import { registerAtRuntime, type SlotEntryChildSpec } from "./slot-registration.ts";
import { Slots } from "./slots.contract.ts";
import { applySlotDeclaration, Slot } from "./slot.decorator.ts";
import { viewInstanceFace, viewInstanceFromProps, viewInstancesOf } from "./view-instances.ts";

/** 一个位置类（`@SlotProvider` 装饰过的抽象类）：视图用它做**类型**关联。 */
export type SlotProviderClass = abstract new (...args: never[]) => unknown;

/** 一个视图位置：`name` 是上游 slot 名，`multi` 决定同位置能否有多个，`scope` 是它的作用域名。 */
export interface SlotProviderOptions {
  /**
   * 位置名，按上游 `SlotMap` 收窄（拼错编不过）。
   *
   * `@SlotProvider` **不声明位置**（声明由 `children` 的占据方做），它只是「用这个位置的名字 + 类型」
   * ——所以这里必须能与上游声明的 key 对上。
   */
  readonly name: keyof SlotMap;
  /** 同位置是否允许多个视图（对应上游 `kind: "list"`）。 */
  readonly multi?: boolean;
  /** 这个位置声明的作用域（对应 `SlotSpec.scope`）；省略是 `root`。 */
  readonly scope?: SlotScope;
  /** keyed 位置必填：这个视图占哪个 key（对应上游 `register({ name, key })`）。 */
  readonly key?: string;
  /**
   * list 位置必填：这个视图在列表里的唯一 id（对应上游 `register({ name, id })`）。
   *
   * 上游对 `kind: "list"` 的位置强制要求 `id`（同一个 id 在同一优先级只能有一个），
   * 而 keyed 位置用 `key`——两者是同一件事在不同 kind 上的名字，所以都要能声明。
   */
  readonly id?: string;
}

const kSlotProvider = Symbol.for("zephyr.slot-provider");
const kSlotView = Symbol.for("zephyr.slot-view");

/**
 * `@SlotProvider` 元数据的形状判据（读的是别的模块挂上来的值，形状要查过再用）。
 * @param value - 反射读到的值。
 * @returns 是不是一份位置声明。
 */
function isSlotProviderOptions(value: unknown): value is SlotProviderOptions {
  if (!isRecord(value)) return false;
  if (typeof value["name"] !== "string") return false;
  const multi = value["multi"];
  if (multi !== undefined && typeof multi !== "boolean") return false;
  const scope = value["scope"];
  return scope === undefined || typeof scope === "string";
}

/**
 * `seats` 字段的形状判据：位置类数组。
 * @param value - 实例上读到的值。
 * @returns 是不是位置类数组。
 */
function isProviderClassList(value: unknown): value is readonly SlotProviderClass[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "function");
}

/**
 * 视图类在实例表里的键：沿原型链找到**最近那个 `@SlotView` 类**（装饰器把包装组件挂在它上面）。
 * @param ctor - 视图实例的 `constructor`（可能是装饰类的子类）。
 * @returns 带 `kSlotView` 的类。
 */
function slotViewKeyOf(ctor: unknown): object {
  let current: unknown = ctor;
  while (isObjectLike(current)) {
    // 逐级**只看自己**的键：要的是「最近那个挂元数据的类」这个**身份**，不是那个值。
    if (propertyOf(current, kSlotView) !== undefined) return current;
    current = Object.getPrototypeOf(current);
  }
  if (isObjectLike(ctor)) return ctor;
  // `this.constructor` 在 ES 里恒是函数：走到这里说明调用方传了非对象，fail loud 比返回一个假键好。
  throw new TypeError(`[slot-view] 视图实例的 constructor 不是对象（拿到 ${typeof ctor}）`);
}

/**
 * 视图基类：`onInit` 里把**自己**注册到 `extends` 的那个位置上。
 *
 * 位置由类型决定（原型链上最近的 `@SlotProvider`），所以视图类里没有 slot 字符串、
 * 也不需要任何装配代码——声明（装饰器）与注册（基类）各归各位。
 */
export abstract class SlotViewBase implements OnInit {
  private readonly slots = inject(Slots);

  /** 上游位置渲染时传下来的 owner props（`render()` 里按需读）。 */
  protected viewProps: unknown;

  /**
   * 本视图占据的位置所**声明**的子位置（位置类数组，不是字符串表）。
   *
   * 对应上游 `register({ children })`：占据者声明位置族，别的包对 `sidebar.panellist`
   * 之类的贡献才挂得进来。写**类**而不是名字——名字由位置类自己的 `@SlotProvider` 决定。
   */
  protected readonly seats: readonly SlotProviderClass[] = [];

  /**
   * 渲染一个**子位置**（用位置**类**关联，不写 slot 字符串）。
   *
   * 位置类就是 `@SlotProvider` 声明的那个抽象类——它带着名字与 kind，视图只引用类型。
   * @param position - 子位置的位置类（必须在本视图的 `children` 里声明过）。
   * @returns 该位置的渲染结果。
   */
  protected child(position: SlotProviderClass): ReactNode {
    const resolved = providerOf(position);
    if (resolved === undefined) {
      throw new Error(
        `${this.constructor.name}.child(${classNameOf(position)})：位置类没有 @SlotProvider`,
      );
    }
    // 位置渲染时渲染器注入的 `renderSlot`（渲染**子位置**）；没有它说明这个视图不是被 slot 渲染的。
    if (!isSlotOwnerProps(this.viewProps)) return null;
    return this.viewProps.renderSlot(resolved.name);
  }

  onInit(): void {
    const resolved = slotViewOf(this.constructor);
    if (resolved === undefined) {
      // `@SlotView` 没生效（或类被复制成两份）：装配期直接报错，不留静默空态。
      throw new Error(
        `@SlotView 的 ${this.constructor.name} 缺少 slotComponent：装饰器未生效（模块双实例？）`,
      );
    }
    // 装配观测（debug 级别）：视图注册到哪个位置、位置是否已声明。
    console.debug(
      `[slot-view] ${this.constructor.name} → ${resolved.name}; entries=${this.slots.entries(resolved.name).length}`,
    );
    // 包装组件渲染时要用这个实例：记在**这次装配**的表里（不是类的静态槽，跨装配会互相覆盖）。
    // 表只给装配期读（诊断 / 装配式登记）；渲染期由注册项的 inject face 把实例撒进 props。
    viewInstancesOf(this.slots).set(slotViewKeyOf(this.constructor), this);
    // keyed 位置用 `key`、list 位置用 `id`：都来自 `@SlotProvider` 声明（视图类里不写 slot 细节）。
    // 上游对 list 位置强制要求 `id`（缺了直接抛），所以没声明 `id` 时退回类名——同一位置的两个视图
    // 类名必然不同，退路也就不会撞号。
    const seatId = resolved.key ?? resolved.id ?? this.constructor.name;
    const options = {
      name: resolved.name,
      ...(resolved.children === undefined ? {} : { children: resolved.children }),
      ...(resolved.key === undefined ? {} : { key: resolved.key }),
      id: seatId,
    };
    // `seats` 只在实例上：注册时把它变成位置声明（`register({ children })`）。
    const children = childrenOf(this);
    const face = viewInstanceFace(this);
    const undo = this.slots.inject(resolved.name, () => {
      // 注册真正落地的观测（`inject` 等位置声明就绪后才执行）。
      console.debug(`[slot-view] registered ${resolved.name}`);
      // **inject face 无条件带**：它是包装组件拿到自己实例的唯一通道（与渲染器无关）。
      // 之前只在 `children` 存在时才带，于是没有子位置的视图永远拿不到实例——真机就是这么炸的。
      return registerAtRuntime(
        this.slots,
        children === undefined
          ? { ...options, inject: () => face }
          : { ...options, children, inject: () => face },
        resolved.component,
      );
    });
    this.disposeRegistration = () => {
      undo();
    };
  }

  private disposeRegistration: (() => void) | undefined;

  onDispose(): void {
    this.disposeRegistration?.();
    this.disposeRegistration = undefined;
  }
}

/** 视图基类要实现的唯一方法。 */
export interface SlotViewImpl {
  /** 上游位置渲染时传下来的 owner props（包装组件每次渲染都写一次）。 */
  viewProps?: unknown;
  render(): ReactNode;
}

/**
 * 位置渲染时上游撒进组件的 owner props 里，我们要用的那一面（`renderSlot` 渲染**子位置**）。
 *
 * 没有它说明这个视图不是被 slot 渲染的（例如被当成普通组件挂上去）：那时子位置就该渲染成空。
 * @param value - `this.viewProps`。
 * @returns 是不是带 `renderSlot` 的 owner props。
 */
function isSlotOwnerProps(value: unknown): value is { renderSlot: (child: string) => ReactNode } {
  return isObjectLike(value) && typeof Reflect.get(value, "renderSlot") === "function";
}

/**
 * 一个已装配的视图实例（`render()` 在就算：那是 `SlotViewImpl` 唯一的实质要求）。
 * @param value - 从 props 取到的值。
 * @returns 是不是视图实例。
 */
function isSlotViewImpl(value: unknown): value is SlotViewImpl {
  return isObjectLike(value) && typeof Reflect.get(value, "render") === "function";
}

/**
 * 从组件 props 取**这一次装配**的视图实例。
 *
 * props 来自上游渲染器原样撒开的 inject face（`scoped-slots.tsx:172-185`），形状是别的模块给的，
 * 所以要查：没有 `render()` 的实例拿去渲染只会得到一句 React 的报错。
 * @param props - 组件收到的 props。
 * @param key - 视图类（实例表的键）。
 * @returns 视图实例。
 * @throws props 里没有可渲染的视图实例。
 */
function slotViewImplOf(props: unknown, key: object): SlotViewImpl {
  const instance = viewInstanceFromProps(props, key);
  if (isSlotViewImpl(instance)) return instance;
  throw new Error(`[slot-view] ${classNameOf(key)} 的 inject face 里没有可渲染的视图实例`);
}

/**
 * 声明一个视图位置。抽象类本身只承载 `name` 与类型身份——`extends` 它的类就是往这个位置提供的视图。
 * @param options - 位置的名字与语义。
 * @returns 类装饰器（用在抽象类上）。
 */
export function SlotProvider(options: SlotProviderOptions): ClassDecorator {
  return (target) => {
    Object.defineProperty(target, kSlotProvider, { value: options, configurable: true });
    // 上游兼容：位置名同时作为静态 `name`（`slots.register({ name })` 用它）。
    Object.defineProperty(target, "name", { value: options.name, configurable: true });
    Injectable()(target);
  };
}

/**
 * 视图类声明的子位置（`seats`）→ 上游 `register({ children })` 的表。
 *
 * 名字与 kind 都来自位置类自己的 `@SlotProvider`；视图只写类。
 * @param cls - 视图类。
 * @returns 子位置表；没有声明时 `undefined`。
 */
function childrenOf(target: unknown): Record<string, SlotEntryChildSpec> | undefined {
  // `seats` 是视图**实例**上的字段（类字段在构造时赋值，原型上没有）。
  const seats = propertyOf(target, "seats");
  if (!isProviderClassList(seats) || seats.length === 0) return undefined;
  const table: Record<string, SlotEntryChildSpec> = {};
  for (const seat of seats) {
    const options = providerOf(seat);
    if (options === undefined) {
      throw new Error(`${constructorNameOf(target)}.seats 里的位置类缺少 @SlotProvider`);
    }
    table[options.name] = {
      kind: options.multi === true ? "list" : "single",
      scope: options.scope ?? "root",
    };
  }
  return table;
}

/** 把一个视图类登记到它 `extends` 的位置上（位置由原型链上最近的 `@SlotProvider` 决定）。 */
function providerOf(cls: unknown): SlotProviderOptions | undefined {
  // 沿原型链找最近的声明（`inheritedPropertyOf` 本身就是这个走法）：值而不是持有者，所以一次就够。
  const found = inheritedPropertyOf(cls, kSlotProvider);
  return isSlotProviderOptions(found) ? found : undefined;
}

/**
 * 标记一个视图类：它 `extends` 的位置就是它出现的地方，`render()` 就是它的内容。
 *
 * 装配时包装成 React 组件（每次挂载 new 一个视图实例，`inject` 的依赖在构造期就位）注册到上游 slot。
 */
export function SlotView(): ClassDecorator {
  return (target) => {
    const provider = providerOf(target);
    if (provider === undefined) {
      throw new Error(
        `@SlotView 的类必须 extends 一个 @SlotProvider 抽象类（${classNameOf(target)}）`,
      );
    }
    Object.defineProperty(target, kSlotView, { value: { provider }, configurable: true });
    // 包装成上游认的 React 组件：视图类本身就是一个 Provider（`inject()` 在它构造期就位），
    // 渲染时从 `app` 取那**一个**已装配的实例，调它的 `render()`。
    const Component: ComponentType = (props: unknown) => {
      // **从 props 取**（注册项的 inject face 被上游原样撒成 props）：这条路与渲染器无关，
      // 上游 `ui-renderer` 直接渲染（dsh 形态）时同样成立。context 不再是唯一来源。
      const instance = slotViewImplOf(props, slotViewKeyOf(target));
      // owner props 透传给视图（`render()` 里用 `this.viewProps` 读）：上游 `AppFrame` 的
      // 位置渲染会带位置专属的 props，丢掉它们会让视图渲染成空内容。
      instance.viewProps = props;
      // `render()` 已经返回 React 元素：直接交回即可。
      // 之前用 `createElement(render.bind(...))` 是把方法当成新组件类型，React 每次渲染都当作新 type
      // 卸载重建，子树里的内容会被整体替换掉。
      return instance.render();
    };
    Object.defineProperty(Component, "name", { value: classNameOf(target) });
    // 把包装组件挂到类上，供 `@Slot` 的应用期读取。
    Object.defineProperty(target, "slotComponent", { value: Component, configurable: true });
    Injectable()(target);
  };
}

/** 读一个视图类对应的上游 slot 名与包装组件（`@Slot` 行用它生成 register 调用）。 */
export function slotViewOf(cls: unknown):
  | {
      name: string;
      key?: string;
      id?: string;
      component: ComponentType;
      children?: Record<string, SlotEntryChildSpec>;
    }
  | undefined {
  const view = inheritedPropertyOf(cls, kSlotView);
  if (!isSlotViewMeta(view)) return undefined;
  const component = propertyOf(cls, "slotComponent");
  if (!isComponent(component)) return undefined;
  const children = childrenOf(cls);
  return {
    name: view.provider.name,
    ...(children === undefined ? {} : { children }),
    ...(view.provider.key === undefined ? {} : { key: view.provider.key }),
    ...(view.provider.id === undefined ? {} : { id: view.provider.id }),
    component,
  };
}

/**
 * `@SlotView` 元数据（`{ provider }`）的形状判据。
 * @param value - 反射读到的值。
 * @returns 是不是一份视图声明。
 */
function isSlotViewMeta(value: unknown): value is { provider: SlotProviderOptions } {
  return isRecord(value) && isSlotProviderOptions(value["provider"]);
}

/**
 * 组件位的形状判据：React 的函数组件与类组件在运行期都是函数（上游只把它挂进记录）。
 * @param value - 反射读到的值。
 * @returns 是不是组件。
 */
function isComponent(value: unknown): value is ComponentType {
  return typeof value === "function";
}

/**
 * 把一组视图注册进它们的声明位置（父决定位置：把子视图类列在这里）。
 *
 * 每个视图的位置来自它 `extends` 的 `@SlotProvider`——**没有手写 slot 字符串**。
 */
@Injectable()
export class SlotViews implements SlotViewImpl {
  private readonly slots = inject(Slots);

  render(): ReactNode {
    return null;
  }

  /** 应用：把每个视图注册到它自己的位置（`inject: true`：等位置被声明）。 */
  install(views: readonly SlotProviderClass[]): () => void {
    const undo: (() => void)[] = [];
    for (const view of views) {
      // 视图类本身就是 Provider：`app.get` 拿它**一个**已装配的实例（依赖在它构造期已就位）。
      const assembled = inject(view);
      if (!isSlotViewImpl(assembled))
        throw new Error(
          `[slot-view] ${classNameOf(view)} 不是装配好的视图 provider（缺少 render()）`,
        );
      viewInstancesOf(this.slots).set(slotViewKeyOf(view), assembled);
      const resolved = slotViewOf(view);
      if (resolved === undefined) throw new Error("不是 @SlotView：没有可注册的组件");
      const options = {
        name: resolved.name,
        ...(resolved.key === undefined ? {} : { key: resolved.key }),
      };
      // 视图类本身就是 Provider：拿它那**一个**已装配的实例，经 inject face 交给包装组件
      // （与 `SlotViewBase.onInit` 同一条通道）。
      const face = viewInstanceFace(assembled);
      undo.push(
        this.slots.inject(resolved.name, () =>
          registerAtRuntime(this.slots, { ...options, inject: () => face }, resolved.component),
        ),
      );
    }
    return () => {
      for (const dispose of [...undo].toReversed()) dispose();
    };
  }
}

export type { Context };
export { applySlotDeclaration, Slot };
