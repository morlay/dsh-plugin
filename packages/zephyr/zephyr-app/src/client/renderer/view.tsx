// `@View`：位置（契约）与视图（实现）的唯一写法——它就是 `@Injectable` 的语法糖。
//
//   @View({ name: "main" })                abstract class MainView {}     // 位置（可带 locale/id/order）
//   @View({ name: "main", root: true })    class LayoutView {             // 根位置（占据者）
//     main = View.seat(MainView);                                         // 声明 + 渲染，同一份
//     contents = View.seat.all(ContentView);
//     private readonly slots = inject(Slots);                                       // 依赖就是 @Injectable 的字段注入
//   }
//   @View({ order: 200, id: "pin" })       class PinItem extends MainView {}   // list 位置的贡献元数据
//   @View()                                class DemoView extends MainView {}  // 贡献：位置由 extends 决定
//
// 语义边界：`provideRoot` / `installScope` / 上游注册项的 `inject` **不在这里**——
// 那是服务与上游插件的事（`@View` 管位置与视图，不管数据面）。
import type { ComponentType, ReactElement, ReactNode } from "react";
import { createContext, createElement, useContext } from "react";
import { inject, Injectable, type OnInit } from "@morlay/zephyr";
import { classNameOf, isObjectLike, isRecord, propertyOf, recordOf } from "../shape.ts";
import { registerAtRuntime, type SlotEntryChildSpec } from "./slot-registration.ts";
import { Slots } from "./slots.contract.ts";
import { viewInstanceFace, viewInstanceFromProps, viewInstancesOf } from "./view-instances.ts";

/** `@View` 的选项。 */
export interface ViewOptions {
  /** 位置名（上游 slot 名）。省略取类名——只有**位置**类该写它。 */
  readonly name?: string;
  /** 根位置：由装配层挂到渲染树根（`layout` 那一层）。 */
  readonly root?: boolean;
  /** 贡献在这条 list 位置上的身份（上游 `register({ id })`）。 */
  readonly id?: string;
  /** 贡献在这条 list 位置上的顺序（数值小的先渲染）。 */
  readonly order?: number;
  /** 位置/贡献的 locale namespace。 */
  readonly locale?: string;
}

const kView = Symbol.for("zephyr.view");
const kOriginal = Symbol.for("zephyr.view-original");
const kComponent = Symbol.for("zephyr.view-component");

/** 视图类在实例表里的键：还原到装饰器包出来的**原类**，装配类与组件两侧才对得上。 */
function instanceKeyOf(ctor: unknown): object {
  const original = propertyOf(ctor, kOriginal);
  if (isObjectLike(original)) return original;
  if (isObjectLike(ctor)) return ctor;
  throw new TypeError(`[view] 视图类的身份不是对象（拿到 ${typeof ctor}）`);
}

/** 位置/贡献的元数据（按原型链查找）。 */
interface ViewMeta {
  readonly options: ViewOptions;
  /** 抽象类 = 位置；具体类 = 贡献（或 `root: true` 的占据者）。 */
  readonly isPosition: boolean;
}

/**
 * `@View` 元数据的形状判据（写它的是本模块，但读到的是别人挂上来的值：形状要查过再用）。
 * @param value - 反射读到的值。
 * @returns 是不是一份视图元数据。
 */
function isViewMeta(value: unknown): value is ViewMeta {
  if (!isRecord(value)) return false;
  if (typeof value["isPosition"] !== "boolean") return false;
  const options = value["options"];
  if (!isRecord(options)) return false;
  const name = options["name"];
  if (name !== undefined && typeof name !== "string") return false;
  const root = options["root"];
  if (root !== undefined && typeof root !== "boolean") return false;
  const id = options["id"];
  if (id !== undefined && typeof id !== "string") return false;
  const order = options["order"];
  if (order !== undefined && typeof order !== "number") return false;
  const locale = options["locale"];
  return locale === undefined || typeof locale === "string";
}

/** 位置类（`@View` 装饰过的抽象类）。 */
export type ViewClass = abstract new (...args: never[]) => unknown;

/** 原型链上最近的 `@View` 元数据。 */
function metaOf(target: unknown): ViewMeta | undefined {
  // 三条链：① 类自身的 `kView`；② 装饰器包装出的装配类的 `kView`（`withRegistration` 写在两边）；
  // ③ `kOriginal` 指回被包装的原类（`this.constructor` 是装配类时走这条）。
  let current: unknown = target;
  while (isObjectLike(current)) {
    const found = propertyOf(current, kView);
    if (isViewMeta(found)) return found;
    const original = propertyOf(current, kOriginal);
    if (original !== undefined) {
      const meta = metaOf(original);
      if (meta !== undefined) return meta;
    }
    current = Object.getPrototypeOf(current);
  }
  return undefined;
}

/**
 * 位置名：位置类自己的 `name`，没有就是类名。
 * @param position - 位置类。
 * @returns 上游 slot 名。
 */
export function positionNameOf(position: ViewClass): string {
  const meta = metaOf(position);
  return meta?.options.name ?? classNameOf(position);
}

/** 渲染期上下文：渲染器在 `renderRoot` 时提供。 */
export interface ViewRenderScope {
  readonly renderSlot: (name: string, owner?: object) => ReactNode;
  readonly ownerProps: object;
}

/** 渲染期上下文。 */
export const ViewScope = createContext<ViewRenderScope | null>(null);

/** 一个 seat：既是声明（登记了位置类），也能直接放进 JSX。 */
export type SeatRef = ReactElement;

/** seat 元素 → 它声明的位置（React 的元素是 frozen，不能挂属性，用 WeakMap）。 */
const seatRegistry = new WeakMap<
  object,
  { readonly position: ViewClass; readonly many: boolean }
>();

/** `View.seat` / `View.seat.all` 渲染出来的组件。 */
function Seat({ position }: { position: ViewClass }): ReactNode {
  const scope = useContext(ViewScope);
  if (scope === null) return null;
  return scope.renderSlot(positionNameOf(position), scope.ownerProps);
}

/**
 * 造一个 seat：**声明与渲染是同一份**（装配时扫实例字段得到位置声明，渲染时它就是 ReactNode）。
 * @param position - 子位置类。
 * @param many - 是否是 list 位置。
 * @returns 带位置类的元素。
 */
function seatOf(position: ViewClass, many: boolean): SeatRef {
  const element = createElement(Seat, { position });
  seatRegistry.set(element, { position, many });
  return element;
}

/** `View.seat` / `View.seat.all`：声明子位置并渲染它。 */
interface SeatDeclaration {
  /** 声明一个子位置并渲染它。 */
  (position: ViewClass): SeatRef;
  /** 声明一条 list 子位置并渲染它。 */
  all(position: ViewClass): SeatRef;
}

const seat: SeatDeclaration = Object.assign(
  (position: ViewClass): SeatRef => seatOf(position, false),
  { all: (position: ViewClass): SeatRef => seatOf(position, true) },
);

/** `@View` 的装饰器面（位置 / 贡献都走它）。 */
interface ViewDecorator {
  /** 标一个位置或一个视图。 */
  (options?: ViewOptions): (target: unknown) => void;
  /** 子位置声明工具（声明与渲染同一份）。 */
  seat: SeatDeclaration;
}

/**
 * 装饰器目标 → 构造面。
 *
 * 装饰器的形参类型是 `unknown`（装饰器可以被用在任何东西上），而本模块要的是「能 new 的类」。
 * 判据在运行期是硬事实：类的 `typeof` 就是 `"function"`。
 * @param value - 装饰器收到的目标。
 * @returns 是不是可构造的类。
 */
function isConstructable(value: unknown): value is new () => object {
  return typeof value === "function";
}

/**
 * 组件位的形状判据：React 的函数组件与类组件在运行期都是函数（上游只把它挂进记录）。
 * @param value - 反射读到的值。
 * @returns 是不是组件。
 */
function isComponentType(value: unknown): value is ComponentType<object> {
  return typeof value === "function";
}

/** 装饰器 + 位置工具。 */
export const View: ViewDecorator = Object.assign(
  (options: ViewOptions = {}) =>
    (target: unknown): unknown => {
      if (!isConstructable(target))
        throw new TypeError(`[view] @View 只能用在类上（拿到 ${typeof target}）`);
      const ctor = target;
      const isPosition = typeof propertyOf(propertyOf(ctor, "prototype"), "render") !== "function";
      Object.defineProperty(ctor, kView, {
        value: { options, isPosition } satisfies ViewMeta,
        configurable: true,
      });
      // 装饰器**自己**把视图变成 provider：不需要每个类都 `extends ViewBase`。
      // `onInit` 也由这里补上（注册到自己的位置）。
      const wired = isPosition ? ctor : withRegistration(ctor);
      Injectable()(wired);
      if (!isPosition) {
        Object.defineProperty(wired, kComponent, {
          value: viewComponentOf(wired),
          configurable: true,
        });
      }
      Object.defineProperty(wired, kView, { value: { options, isPosition }, configurable: true });
      // **返回**装配类：`providers: [LayoutView]` 拿到的必须是有 `onInit` 的那个。
      return wired;
    },
  { seat },
);

/**
 * 给视图类补上 `onInit`（把贡献注册到它的位置）与 `slots`/`viewProps` 字段。
 *
 * 这样视图类**不需要** `extends ViewBase`——装饰器自己完成接线。
 * @param ctor - 视图类。
 * @returns 装配后的子类（保持 `extends` 关系）。
 */
function withRegistration(ctor: new () => object): new () => object {
  const registered = class Registered extends ctor implements OnInit {
    /** 槽注册表：`inject()` 是**登记式**的（构造期登记、`resolvePending` 统一解析），所以必须是字段。 */
    protected readonly slots = inject(Slots);

    /** 上游位置渲染时传下来的 owner props。 */
    protected viewProps: unknown;

    onInit(): void {
      // 渲染期要用的就是**这个**实例（`construct` + `resolvePending` 已经把字段换成真依赖）。
      // 记在**这次装配**的表里（不是类的静态槽）：同进程第二次装配不许覆盖第一次的实例。
      viewInstancesOf(this.slots).set(instanceKeyOf(this.constructor), this);
      const slots = this.slots;
      const registration = viewRegistrationOf(this.constructor);
      if (registration === undefined) return;
      const children = childrenOfView(this);
      // **inject face 带实例**：上游把它的返回值原样撒成组件 props（`scoped-slots.tsx:172-185`），
      // 组件从 props 取自己——这条路与渲染器无关（dsh 形态用上游渲染器时同样成立）。
      const face = viewInstanceFace(this);
      slots.inject(registration.name, () =>
        registerAtRuntime(
          slots,
          {
            ...registration.options,
            name: registration.name,
            ...(children === undefined ? {} : { children }),
            inject: () => face,
          },
          registration.component,
        ),
      );
    }
  };
  // 装配类指回原类：`metaOf`/`viewRegistrationOf` 靠它找到 `@View` 元数据。
  Object.defineProperty(registered, kOriginal, { value: ctor, configurable: true });
  return registered;
}

/** 装配后的视图实例：字段注入已就位，`viewProps` 与 `render` 由视图类提供。 */
interface ViewInstance {
  /** 上游位置渲染时传下来的 owner props。 */
  viewProps?: unknown;
  /** 视图内容。 */
  render(): ReactElement;
}

/**
 * 装配实例的形状判据（`render()` 在就算：那是 `ViewInstance` 唯一的实质要求）。
 * @param value - 反射读到的值。
 * @returns 是不是视图实例。
 */
function isViewInstance(value: unknown): value is ViewInstance {
  return isObjectLike(value) && typeof Reflect.get(value, "render") === "function";
}

/**
 * 从组件 props 取本装配的视图实例（inject face 被上游原样撒成 props）。
 * @param props - 组件收到的 props。
 * @param key - 视图类的身份。
 * @returns 视图实例。
 * @throws props 里没有可渲染的视图实例。
 */
function viewInstanceOf(props: unknown, key: object): ViewInstance {
  const instance = viewInstanceFromProps(props, key);
  if (isViewInstance(instance)) return instance;
  throw new Error(`[view] ${classNameOf(key)} 的 inject face 里没有可渲染的视图实例`);
}

/** 把一个视图类包成 React 组件（每次渲染从本 app 的实例表取实例，注入在构造期就位）。 */
function viewComponentOf(ctor: new () => object): ComponentType<object> {
  const key = instanceKeyOf(ctor);
  return (props) => {
    // **从 props 取实例**（注册项的 inject face 被上游原样撒成 props）：与渲染器无关。
    const instance = viewInstanceOf(props, key);
    instance.viewProps = props;
    return instance.render();
  };
}

/** 扫一个视图实例上的 seat 字段 → 上游 `register({ children })` 的表。 */
export function childrenOfView(
  instance: object,
): Record<string, SlotEntryChildSpec> | undefined {
  const table: Record<string, SlotEntryChildSpec> = {};
  for (const value of Object.values(recordOf(instance, "视图实例"))) {
    if (!isObjectLike(value)) continue;
    const seatRef = seatRegistry.get(value);
    if (seatRef === undefined) continue;
    table[positionNameOf(seatRef.position)] = {
      // `View.seat.all` 就是 list——位置类上不用再写 `many`。
      kind: seatRef.many ? "list" : "single",
      // seat 只有 root 作用域：要别的作用域就换成 `@SlotProvider({ scope })` 声明位置。
      scope: "root",
    };
  }
  return Object.keys(table).length === 0 ? undefined : table;
}

/**
 * 可选的视图基类：只提供 `viewProps` 字段。
 *
 * 注册由 `@View` 装饰器自己完成（`withRegistration`），所以**不需要**继承它——
 * 保留它是为了「视图想自己写 `onInit` 时有一个共同的父类」。
 */
export abstract class ViewBase {
  /** 上游位置渲染时传下来的 owner props。 */
  protected viewProps: unknown;
}

/** 一个视图类的注册信息（位置名 + 组件 + list 元数据）。 */
export function viewRegistrationOf(cls: unknown):
  | {
      name: string;
      component: ComponentType<object>;
      options: { id?: string; order?: number; locale?: string };
    }
  | undefined {
  const meta = metaOf(cls);
  if (meta === undefined || meta.isPosition) return undefined;
  const component = propertyOf(cls, kComponent);
  if (!isComponentType(component)) return undefined;
  // 自己写了 `name` 的贡献/根位置：位置就是它自己（占据者）；否则看 `extends` 的位置类。
  const own = meta.options.name;
  // `cls` 可能是装配类（`withRegistration` 返回的子类）：先还原到原类，再取它的父类当位置。
  const original = propertyOf(cls, kOriginal) ?? cls;
  // 父类就是位置类：`getPrototypeOf` 的返回是「任意」，直接按构造面声明（单点收窄，不经过 unknown）。
  const position: ViewClass = Object.getPrototypeOf(original);
  return {
    name: own ?? positionNameOf(position),
    component,
    options: {
      // keyed 位置（`main` 等）要 `key`，list 位置要 `id`：`@View({ id })` 两处都映射。
      ...(meta.options.id === undefined ? {} : { id: meta.options.id, key: meta.options.id }),
      ...(meta.options.order === undefined ? {} : { order: meta.options.order }),
      ...(meta.options.locale === undefined ? {} : { locale: meta.options.locale }),
    },
  };
}

/** 类名（`ViewClass` 只声明构造面，`name` 在静态面上没有，所以转发 {@link classNameOf}）。 */
export { classNameOf };