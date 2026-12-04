// `@Setting`：把「这一行的配置住哪个命名空间、它的 schema 长什么样」声明在类上。
//
// setting 域只提供**基础能力**（文档读写、schema 注册表）；具体的设置项由各自的模块注册——
// 和 tools 一样：工具定义在上游插件里，本仓只负责"把它交给装配面"。
//
// 装饰器只写元数据（不碰实例）：读持久化值、mount 上游插件、注册 schema 这三步模板由 `settingRow`
// 的 mixin 执行，实现类只剩"声明依赖"。
import { inject, type Context } from "@morlay/zephyr";
import { Setting as SettingService } from "@morlay/zephyr-app";
import { SettingSchema } from "@morlay/zephyr-app";
import { mergeTree } from "./setting.service.ts";
import { isSettingDocument } from "./setting-view.ts";

/** 一个设置项的声明。 */
export interface SettingOptions {
  /** 上游命名空间：配置文档的键（`<dataDir>/settings.toml`），也是 `listConfigurableProviders()` 的 `settingsNs`。 */
  readonly ns: string;
  /** 该行的上游 `Config`（schemastery）：设置页用它重建表单。 */
  readonly config?: { toJSON(): unknown };
}

const OPTIONS = Symbol.for("zephyr.setting");

/**
 * 声明一个设置项。
 * @param options - 命名空间与 schema。
 * @returns 类装饰器。
 */
export function Setting(options: SettingOptions): ClassDecorator {
  return (target) => {
    Object.defineProperty(target, OPTIONS, { value: options, configurable: true });
  };
}

/** 适配行的挂载口（`fromCordis` 的产物运行期有它；`T` 的静态类型只保证 `object`）。 */
type MountFn = (ctx: Context, config?: unknown, deps?: Record<string, unknown>) => Promise<void>;

/**
 * 这个值能不能当挂载口（判据是"是个函数"；签名由适配行的构造约定保证）。
 * @param value - 待判的值。
 * @returns 是函数为 `true`。
 */
function isMountFn(value: unknown): value is MountFn {
  return typeof value === "function";
}

/**
 * 取适配行的 `mount`。
 * @param row - 设置行实例。
 * @returns 挂载口。
 * @throws TypeError 不是适配行时抛。
 */
function mountOf(row: object): MountFn {
  const mount: unknown = Reflect.get(row, "mount");
  if (!isMountFn(mount)) throw new TypeError("[setting] 设置行不是适配行：没有 mount");
  return mount;
}

/**
 * 适配行实例上的行 config（`fromCordis` 把 `rowConfig` 放在实例上）。
 * @param row - 设置行实例。
 * @returns 行 config；不是普通对象时给空对象。
 */
function rowConfigOf(row: object): Readonly<Record<string, unknown>> {
  const rowConfig: unknown = Reflect.get(row, "rowConfig");
  return isSettingDocument(rowConfig) ? rowConfig : {};
}

/**
 * 取类（含其父类链）上的设置项声明。
 * @param target - 类或实例。
 * @returns 声明；没有时 `undefined`。
 */
export function settingOptionsOf(target: object): SettingOptions | undefined {
  for (
    let current: object | null = target;
    current !== null;
    current = Object.getPrototypeOf(current)
  ) {
    const own = Object.getOwnPropertyDescriptor(current, OPTIONS);
    if (own !== undefined && isSettingOptions(own.value)) return own.value;
  }
  return undefined;
}

/**
 * 元数据是不是一个设置项声明（`ns` 是字符串，`config` 可选且是对象）。
 * @param value - `getOwnPropertyDescriptor(...).value`（`any`）。
 * @returns 是声明为 `true`。
 */
function isSettingOptions(value: unknown): value is SettingOptions {
  if (typeof value !== "object" || value === null) return false;
  const ns: unknown = Reflect.get(value, "ns");
  if (typeof ns !== "string") return false;
  const config: unknown = Reflect.get(value, "config");
  if (config === undefined) return true;
  // schemastery 的 `Schema` 是**可调用的**（`schema(value)` 求值），所以 `typeof` 是 "function" 的也算声明；
  // 判据落在它真正要提供的能力上（`toJSON()`：`SettingSchema.register` 用它序列化）。
  if (typeof config === "function") return typeof Reflect.get(config, "toJSON") === "function";
  return typeof config === "object" && config !== null;
}

/**
 * 给上游适配行套上「读持久化 → mount → 注册 schema」的模板。
 *
 * 实现类只需要覆写 `settingDeps()`（把上游插件要的服务交出去），并在类上写 `@Setting({...})`。
 *
 * 返回 `T` 而不是"新类"：TS 的 mixin 无法把 `class extends Base` 的实例归约到 `T`（`Base` 是泛型构造器），
 * 所以这里不新建类型，而是把模板**并回** `Base`（`Object.assign` 的返回值类型是 `typeof SettingRow & T`，
 * 可赋给 `T`，模板成员仍在）。静态面本来就是同一份（`SettingRow extends Base`），并一次没有运行期差异。
 *
 * `settingDeps()` 的默认实现抛错而不是 `abstract`：非抽象类才拿得到具体构造签名（`abstract new` 不能
 * 赋给 `T`）。漏写的实现类会在装配期 `onInit` 当场报，报错文案说清该写什么。
 * @param Base - `fromCordis(...)` 得到的类。
 * @returns 套好模板的类。
 */
// oxlint-disable-next-line typescript/no-explicit-any -- mixin 的构造签名必须是 `any[]`（TS 的硬要求）。
export function settingRow<T extends new (...args: any[]) => object>(Base: T): T {
  class SettingRow extends Base {
    /** 设置文档：这一行的命名空间写着它的配置。 */
    private readonly setting = inject.optional(SettingService);

    private readonly schemas = inject(SettingSchema);

    /**
     * 交给上游插件的服务依赖（子类覆写）。
     * @returns 依赖表。
     * @throws Error 没有覆写时抛。
     */
    protected settingDeps(): Record<string, unknown> {
      throw new Error(
        `[setting] ${this.constructor.name} 没有实现 ` +
          "settingRow 模板要求的 protected settingDeps(): Record<string, unknown>——" +
          "它要把上游插件要的服务交出去（返回一个依赖表，key 是上游读的服务名）",
      );
    }

    async onInit(ctx: Context): Promise<void> {
      const options = settingOptionsOf(this.constructor);
      // 先应用**持久化**的配置：`settings.toml` 里的值在启动时就该生效。
      // 它是**用户层（diff）**，只含相对「schema 默认 ⊕ 装配层」的差异，所以下面要深合并进 `rowConfig`。
      const persisted = options === undefined ? undefined : this.setting?.snapshot()[options.ns];
      const rowConfig = rowConfigOf(this);
      // **深合并而不是浅合并**：用户层只剩差异，浅合并会把 `providers` 这类整段换掉——装配层配好、
      // 用户没碰过的 provider 会从**运行期**消失（设置页里还在，模型实际不可用）。
      const config =
        isSettingDocument(persisted) ? mergeTree(rowConfig, persisted) : rowConfig;
      await mountOf(this).call(this, ctx, config, this.settingDeps());
      if (options?.config !== undefined) {
        // 注册**活 schema** + **行 config**（装配层）：设置页的视图按「schema 默认 → base → 用户层」
        // 算生效值。少了 base，装配里 `configure` 配好的 provider 在页面上永远是「未配置」。
        this.schemas.register(options.ns, options.config, rowConfig);
      }
    }
  }
  return Object.assign(SettingRow, Base);
}
// 旧名：`Setting` 的别名（调用点仍写 `SettingDeclaration as Setting`）。
export { Setting as SettingDeclaration };
