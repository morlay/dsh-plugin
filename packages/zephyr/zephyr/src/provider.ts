// 装配清单：`provide([...])` 是声明，`configure` / `without` 是 feature。
import type { Newable } from "./injection.ts";
import { isRecord, propertyOf } from "./compat/shape.ts";
import { kProvider, providerOfPlugin, tokenMetaOf } from "./token.ts";

/**
 * 一份应用过 feature 的清单**就是**原来的那份清单：类型层按字面量 `L` 保守处理（编译期「缺提供者」
 * 检查靠它认出每个条目的实例），运行期条目会增删——这条判据把「保守处理」写在代码里。
 * @param value - 应用过 feature 的清单。
 * @returns 同一份清单（按 `L` 看）。
 */
function appliedListOf<const L extends ProviderList>(value: ProviderList | L): L {
  if (!isProviderListOf(value))
    throw new TypeError("[zephyr] 应用 feature 之后清单不再是数组");
  return value;
}

/**
 * 判据：清单条目仍然是清单（数组即成立；类型层按 `L` 收口，见 {@link appliedListOf}）。
 * @param value - 应用过 feature 的清单。
 * @returns 是不是清单。
 */
function isProviderListOf<const L extends ProviderList>(value: ProviderList | L): value is L {
  return Array.isArray(value);
}

/**
 * Provider 类声明的 Config 的输出类型。
 *
 * 行配置就是它的 `Partial`——默认值由 `Config` 自己补，行只写差异。没有 `static Config` 的类给 `unknown`。
 */
/**
 * 实现类的配置类型。
 *
 * 两种来源，类型层面按优先级：
 * 1. **`static Config`**（上游 cordis 行的惯例；类型解析先看它）；
 * 2. **构造函数参数**（本仓库的实现类：配置落在构造参数上）。
 *
 * 都没有就是 `undefined`——`DeepPartial` 下等于"不许配"，写错字段当场报错，而不是退化成 `any`。
 */
export type ConfigOf<P> = P extends { Config: (input?: never) => infer O }
  ? O
  : P extends new (config?: infer C, ...rest: never[]) => unknown
    ? C
    : // 适配行/上游插件：配置类型由上游的 `static Config` 在运行期校验，这里不收紧。
      unknown;

/** 深可选：对象逐键，数组与标量原样。 */
export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/**
 * 可构造的 Provider 面：**契约类允许 `abstract`**（它本身不实例化，装配器只 `new` 实现类，
 * 但清单与令牌表里会出现契约本身——`ScopedRows` / `Debugger` 就是这一档）。
 */
export type ProviderImpl = abstract new (...args: never[]) => unknown;

/** 一个 Provider 条目：默认按类构造；`configure` 之后带上 config。 */
export interface ClassProvider<P extends ProviderImpl = ProviderImpl> {
  readonly provide: P;
  readonly config?: DeepPartial<ConfigOf<P>> | undefined;
}

/** 现算一个值的条目。 */
export interface FactoryProvider {
  readonly provide: object;
  readonly useFactory: (ctx: unknown) => unknown;
}

/** 直接给一个值的条目。 */
export interface ValueProvider {
  readonly provide: object;
  readonly useValue: unknown;
}

/** 清单里的插件条目：一个普通 cordis 插件对象，带着 `kProvider` 标记（本包没有 `toCordis()` 工厂）。 */
export interface PluginProviderEntry {
  readonly name: string;
  readonly Config?: (input?: never) => unknown;
  readonly [kProvider]: Newable<unknown>;
  apply(...args: never[]): unknown;
}

/** 清单里可以写的东西。 */
export type ProviderEntry =
  | ProviderImpl
  | ClassProvider
  | FactoryProvider
  | ValueProvider
  | PluginProviderEntry;

/** 一份清单：只放条目；`configure` / `without` 是调用方叠加的 feature，不进清单。 */
export type ProviderList = readonly ProviderEntry[];

/** 清单变换（`configure` / `without` 的产物）。 */
export interface ProviderFeature {
  readonly apply: (list: ProviderList) => ProviderList;
}

/**
 * 声明一份清单，并给出叠加 feature 的装配函数。
 *
 * 清单只放条目；默认配置用**第二个参数**的 `configure(...)` 表达——不写进清单、也不写成
 * `{ provide, config }`，这样 `configure` 能把实现类的 `static Config` 推导到 patch 上。
 * 调用方传的 feature 排在默认值之后，因此可以覆盖域默认值。
 * @param list - 条目清单。
 * @param defaults - 域默认 feature（`configure` / `without`）。
 * @returns `(...features) => 条目清单`。
 */
export function provide<const L extends ProviderList>(
  list: L,
  defaults: readonly ProviderFeature[] = [],
): (...features: ProviderFeature[]) => L {
  // 返回类型保留清单的字面量：`bootstrapApplication` 的编译期检查靠它认出每个条目的实例，
  // 退化成 `ProviderEntry[]` 会让所有注入判成"缺提供者"。feature 会增删条目，类型层沿用 `L`
  // 保守处理（与「`without()` 剔掉的条目仍算提供过」同一口径）。
  return (...features) =>
    [...defaults, ...features].reduce<L>(
      // feature 会增删条目，运行期不再保证是 `L`——类型层按「清单字面量」保守处理（见上）。
      // 单断言是**收窄**（`L extends ProviderList`），不是「随便塞」。
      (current, feature) => appliedListOf<L>(feature.apply(current)),
      list,
    );
}

/**
 * 给某个实现挂 config：按实现类定位条目，深合并后替换。
 * @param impl - 实现类。
 * @param patch - 配置补丁。
 * @returns 清单 feature。
 */
export function configure<P extends ProviderImpl>(
  impl: P,
  patch: DeepPartial<ConfigOf<P>>,
): ProviderFeature {
  return {
    apply: (list) =>
      list.map((entry) => {
        if (entryOf(entry) !== impl) return entry;
        return { provide: impl, config: merge(configOf(entry), patch) };
      }),
  };
}

/**
 * 从清单里剔除某个实现。
 * @param impl - 实现类。
 * @returns 清单 feature。
 */
export function without(impl: ProviderImpl): ProviderFeature {
  return { apply: (list) => list.filter((entry) => entryOf(entry) !== impl) };
}

/**
 * 条目对应的实现类（值 / 工厂条目取 `provide`）。
 * @param entry - 清单条目。
 * @returns 实现的构造面。
 */
/**
 * 条目的实现类；认不出形态时给 `undefined`（**不抛**）。
 *
 * 两处用途不同：装配主循环要 fail loud（用 `entryOf`），而「清单里已经提供了哪些令牌」这份预扫
 * 必须容错——未转换的裸插件在那儿先被静默跳过，报错留给 `assertDslEntry` 的专门文案。
 * @param entry - 清单条目。
 * @returns 实现类，或 `undefined`。
 */
export function entryOfOrUndefined(entry: ProviderEntry): ProviderImpl | undefined {
  if (isProviderImpl(entry)) return entry;
  const plugin = providerOfPlugin(entry);
  if (isProviderImpl(plugin)) return plugin;
  const declared = propertyOf(entry, "provide");
  return isProviderImpl(declared) ? declared : undefined;
}

export function entryOf(entry: ProviderEntry): ProviderImpl {
  if (isProviderImpl(entry)) return entry;
  const plugin = providerOfPlugin(entry);
  if (isProviderImpl(plugin)) return plugin;
  const declared = propertyOf(entry, "provide");
  if (!isProviderImpl(declared)) {
    throw new TypeError(`[zephyr] 清单条目没有可构造的实现（provide 是 ${typeof declared}）`);
  }
  return declared;
}

/**
 * 判据：值能不能当 Provider 的实现（可构造的类 / 函数插件；`abstract` 在运行期没有痕迹）。
 * @param value - 候选值。
 * @returns 是不是可构造的。
 */
function isProviderImpl(value: unknown): value is ProviderImpl {
  return typeof value === "function";
}

/**
 * 把 Provider 实现按其**可构造**用（契约类本身是 `abstract`：装配只 `new` 实现类，
 * 而运行期「抽象」没有痕迹——这一步是把静态标记放下的那一处）。
 * @param impl - Provider 实现。
 * @returns 可 `new` 的构造面。
 * @throws 它不可构造。
 */
export function concreteOf(impl: ProviderImpl): Constructible {
  if (!isConcrete(impl)) throw new TypeError("[zephyr] Provider 实现不可构造");
  return impl;
}

/** 可 `new` 的构造面（配置可选：装配与单行装配都按这个形状建实例）。 */
type Constructible = new (config?: unknown) => unknown;

/**
 * 判据：可 `new`（与 {@link concreteOf} 配对）。
 * @param value - Provider 实现。
 * @returns 能不能 `new`。
 */
function isConcrete(value: unknown): value is Constructible {
  return typeof value === "function";
}

/**
 * 条目上已有的 config。
 * @param entry - 清单条目。
 * @returns config，或 `undefined`。
 */
export function configOf(entry: ProviderEntry): Record<string, unknown> | undefined {
  const config = propertyOf(entry, "config");
  return isRecord(config) ? config : undefined;
}

/**
 * 条目的服务名（来自令牌元数据）。
 * @param entry - 清单条目。
 * @returns 服务名。
 */
export function entryNameOf(entry: ProviderEntry): string {
  return tokenMetaOf(entryOf(entry)).name;
}

/**
 * 深合并：对象逐键，数组整体替换。
 * @param base - 原有配置。
 * @param patch - 补丁。
 * @returns 合并结果。
 */
function merge(base: Record<string, unknown> | undefined, patch: unknown): unknown {
  // 非对象配置（数组、标量）整体替换：`configure` 的 patch 类型是 `DeepPartial<ConfigOf<Impl>>`，
  // 但实现类的 Config 也可能是数组（`ClientRows` 就是包名清单），按索引拆成对象会让下游拿到 `{}`。
  if (!isPlainObject(patch)) return patch;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const previous = merged[key];
    merged[key] = isPlainObject(previous) && isPlainObject(value) ? merge(previous, value) : value;
  }
  return merged;
}

/**
 * 是否是普通对象（数组与类实例都不算）。
 * @param value - 待判断的值。
 * @returns 判断结果。
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}