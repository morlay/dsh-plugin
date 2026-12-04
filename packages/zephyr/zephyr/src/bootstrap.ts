// 装配入口：清单 → cordis 插件序列 → App。
//
// 运行期语义全归 cordis：服务注册走 `ctx.provide(name, value)`，依赖读取走 `ctx.get(name)`，
// 生命周期走 `ctx.effect`。这里只做三件事：实例化、回填注入、按清单顺序挂 onInit。
import { Context as CordisContext } from "@deepseek-ai/cordis/src/context.ts";
import { ScopedRows } from "./scoped-rows.ts";
import type { Context, Lifecycle, TokenClass } from "./injection.ts";
import { callableOf, isObjectLike, isRecord, messageOf, propertyOf } from "./compat/shape.ts";

/**
 * cordis ctx 上的 `reflect` 面（模块增强挂的：我们的 program 不加载那份声明，经反射读并判一次）。
 * @param ctx - cordis ctx。
 * @returns reflect 面。
 * @throws 它没有 reflect（不是 cordis 的 ctx）。
 */
function reflectOf(ctx: unknown): object {
  const reflect = propertyOf(ctx, "reflect");
  if (!isObjectLike(reflect)) throw new TypeError("[zephyr] cordis ctx 上没有 reflect");
  return reflect;
}

/**
 * 取一个对象上的方法（`this` 绑回它）。
 * @param holder - 方法所在的对象。
 * @param name - 方法名。
 * @returns 调用口。
 * @throws 该成员不是函数。
 */
function methodOn(holder: object, name: string): (...args: readonly unknown[]) => unknown {
  const method = callableOf(holder, name);
  if (method === undefined) throw new TypeError(`[zephyr] 上游面没有方法 ${name}`);
  return method;
}

/**
 * cordis store 的读口（`ctx.get(name, strict?)`）。
 * @param ctx - cordis ctx。
 * @returns 读口。
 */
function storeReaderOf(ctx: unknown): (name: string, strict?: boolean) => unknown {
  if (!isObjectLike(ctx)) throw new TypeError("[zephyr] 装配入参不是 cordis ctx");
  return methodOn(ctx, "get");
}

/**
 * 值能不能当本包的 `Context` 用（cordis ctx 的加宽面：`get` / `provide` / `plugin` 都在）。
 * @param value - 候选值。
 * @returns 是不是本包的 ctx。
 */
function isAppContext(value: unknown): value is Context {
  return (
    isObjectLike(value) &&
    typeof Reflect.get(value, "get") === "function" &&
    typeof Reflect.get(value, "plugin") === "function"
  );
}

/**
 * 把 cordis 交给插件的子 ctx 当本包的 `Context` 用。
 * @param value - 子 ctx。
 * @returns 本包的 ctx。
 * @throws 它不是 cordis ctx。
 */
function appContextOf(value: unknown): Context {
  if (!isAppContext(value)) throw new TypeError("[zephyr] 行的 ctx 不是 cordis ctx");
  return value;
}

/**
 * fiber 的 `dispose()`（cordis 的 fiber 在类型面上没有声明它：按名字取、判过再调）。
 * @param fiber - `ctx.plugin(...)` 的产物。
 * @returns 卸载函数。
 */
function disposeOf(fiber: unknown): () => Promise<void> {
  const dispose = callableOf(fiber, "dispose");
  if (dispose === undefined) throw new TypeError("[zephyr] fiber 上没有 dispose");
  return async () => {
    await dispose();
  };
}

/**
 * 读 store 里的一个登记项（形状由 cordis 的 `ReflectService.store` 决定：按名字读再判）。
 * @param value - store 的一格。
 * @returns 登记项，或 `undefined`。
 */
function recordOrUndefined(value: unknown): { name?: string; value?: unknown } | undefined {
  if (!isObjectLike(value)) return undefined;
  const name = propertyOf(value, "name");
  return {
    ...(typeof name === "string" ? { name } : {}),
    value: propertyOf(value, "value"),
  };
}

/**
 * 令牌 → 表里的那个对象（`Function | object`；运行期两者都是对象）。
 * @param token - 令牌。
 * @returns 表键。
 * @throws 令牌不是对象。
 */
function tokenObjectOf(token: unknown): object {
  if (!isObjectLike(token)) throw new TypeError(`[zephyr] 令牌不是对象（拿到 ${typeof token}）`);
  return token;
}

/**
 * 行实例的生命周期面（`Lifecycle` 的成员全可选：是对象即可）。
 * @param instance - 行实例。
 * @returns 生命周期面。
 * @throws 实例不是对象。
 */
function lifecycleOf(instance: unknown): Lifecycle & object {
  if (!isObjectLike(instance))
    throw new TypeError(`[zephyr] 行实例不是对象（拿到 ${typeof instance}）`);
  return instance;
}

/**
 * 令牌表里的单值：按令牌取出的就是那个令牌的 `T`。
 *
 * 类型不落运行期，这一条由**写入方**保证（`instances` 的每个位置只在 provide 该令牌时写一次）；
 * 这里能做的是把「值必须存在」写成运行期判据。
 * @param value - 表里的值。
 * @returns 同一个值（按 `T` 看）。
 * @throws 值是 undefined。
 */
function tokenValueOf<T>(value: unknown, token: TokenClass<T>): T {
  if (!isTokenValueOf(value, token)) throw new TypeError("[zephyr] 令牌表里没有这个值");
  return value;
}

/**
 * 令牌值的判据（见 {@link tokenValueOf}：类型的来源是令牌本身）。
 * @param value - 表里的值。
 * @returns 值不是 undefined。
 */
function isTokenValueOf<T>(value: unknown, token: TokenClass<T>): value is T {
  // 令牌只用来定 `T`（类型不落运行期，运行期能查的只有「值在不在」）。
  void token;
  return value !== undefined;
}

/**
 * 令牌表里的多值（每个都是那个令牌的 `T`，见 {@link tokenValueOf}）。
 * @param values - 表里的值数组。
 * @returns 同一个数组（按 `T[]` 看）。
 */
function tokenListOf<T>(values: readonly unknown[], token: TokenClass<T>): T[] {
  return values.map((value) => tokenValueOf(value, token));
}
import type { ProvidersCoverage } from "./coverage.ts";
import { Debugger, DebuggerDefault, type DebugSnapshot } from "./debugger.ts";
import { EventEmitter } from "./event-emitter.ts";
import { Logger } from "./logger.ts";
import {
  concreteOf,
  configOf,
  entryOf,
  entryOfOrUndefined,
  type ProviderEntry,
  type ProviderImpl,
  type ProviderList,
} from "./provider.ts";
import {
  injectPlaceholderOf,
  isValueToken,
  kAdapted,
  kFace,
  kMounted,
  kRowOwner,
  providerOfPlugin,
  rowNameOf,
  hasTokenMeta,
  tokenMetaOf,
  tokenNamed,
} from "./token.ts";

/**
 * 装配入口收的 ctx 面：本仓 `Context` 与 cordis 的 `Context` 是**两条 import 路径的两份声明**
 * （`injection.ts` 从包根拿它的瘦面，本文件从 `cordis/src/context.ts` 拿带 `events` / `fiber` 增强的
 * 完整面），运行期却是同一个对象。这里按装配真正用到的成员判一次，缺就抛——比在调用点 `as never`
 * 诚实：真缺时在装配入口当场报，而不是装配中途读到 `undefined` 才炸。
 * @param ctx - 调用方给的 ctx（本仓 `Context` 或 cordis 的）。
 * @returns 装配内部用的 cordis ctx。
 * @throws ctx 不是 cordis 的 ctx 面。
 */
function assemblyCtxOf(ctx: Context | CordisContext): CordisContext {
  if (!isCordisContextFace(ctx)) {
    throw new TypeError("[zephyr] 传入的 ctx 不是 cordis 的 ctx 面（缺 plugin / effect / get / provide / on / emit）");
  }
  return ctx;
}

/**
 * 值是不是 cordis 的 ctx 面：装行、注册服务、派发事件用到的那些方法都在。
 *
 * 不逐个核 cordis 的内部成员（`set` / `accessor` / `mixin` 来自它的 registry mixin，`fiber` 是属性不是方法）：
 * 判据落在「装配会不会在这份值上炸」上，与 `ctxOfApp` 同一口径。
 * @param value - 待判的值。
 * @returns 能不能当 `CordisContext` 用。
 */
function isCordisContextFace(value: unknown): value is CordisContext {
  if (typeof value !== "object" || value === null) return false;
  return ["plugin", "effect", "get", "provide", "on", "emit"].every(
    (key) => typeof Reflect.get(value, key) === "function",
  );
}

/** 装配选项。 */
export interface BootstrapOptions {
  readonly providers: ProviderList;
  /** 启动预算；**当前 bootstrap 尚未消费**（保留字段，清理前不要依赖它）。 */
  readonly timeoutMs?: number;
  /**
   * 已有 ctx（宿主装配时传）：不新建、也不负责销毁它。
   *
   * 给「已经活在别人的 cordis 树里」的场景用（dsh 的行入口）：行挂到传入的 ctx 上，
   * `dispose()` 只拆装配、不销毁宿主 ctx。
   *
   * 收本仓 `Context` 也行（行入口拿到的就是它）：两者运行期同一个对象，身份差别见 `assemblyCtxOf`。
   */
  readonly ctx?: Context | CordisContext;
}

/** 装配结果。 */
export interface App {
  /** 装配用的 cordis 根 ctx。 */
  readonly ctx: CordisContext;
  /**
   * 按契约取服务；没有就是装配错误（这里抛，不返回 `undefined`）。
   * @param token - 契约。
   * @returns 实例。
   */
  get<T>(token: TokenClass<T>): T;
  /**
   * 按契约取服务，没有给 `undefined`。
   * @param token - 契约。
   * @returns 实例或 `undefined`。
   */
  tryGet<T>(token: TokenClass<T>): T | undefined;
  /**
   * 多值令牌的全部实现（按清单顺序）。
   * @param token - 多值契约。
   * @returns 实例数组。
   */
  getAll<T>(token: TokenClass<T>): T[];
  /** 卸载：逆序跑 `onDispose`，再销毁 cordis 根 ctx。 */
  dispose(): Promise<void>;
}

/**
 * 按清单装配一个应用。
 * @param options - 清单与启动上限。
 * @returns 装配结果。
 */
export async function bootstrapApplication<const L extends ProviderList>(
  options: {
    readonly providers: L;
    readonly timeoutMs?: number;
    readonly ctx?: Context | CordisContext;
  } & ProvidersCoverage<L>,
): Promise<App> {
  const hostCtx = options.ctx === undefined ? undefined : assemblyCtxOf(options.ctx);
  const ownsCtx = hostCtx === undefined;
  const ctx = hostCtx ?? new CordisContext();
  // 宿主树（ctx 是调用方传进来的）里已经发布的服务：装配只补自己拥有的行，依赖可以来自宿主。
  const reader = { get: storeReaderOf(ctx) };
  const hostedValue = (meta: { readonly name: string }): unknown => {
    if (options.ctx === undefined) return undefined;
    return reader.get(meta.name, false);
  };
  const hosted = (meta: { readonly name: string }): boolean => hostedValue(meta) !== undefined;
  // 诊断快照：装配过程一直在写，`app.get(Debugger).diagnostics()` 读到的就是最终结果。
  let snapshot: DebugSnapshot = { rows: [], names: [], tokens: [] };
  // 令牌表：单值 / 多值。per-agent 的装行能力要能在装每一行时读它（应用根的服务对它可见）。
  const instances = new Map<object, unknown>();
  const multi = new Map<object, unknown[]>();
  // 预扫只用来判「这个令牌清单里有没有」：认不出的条目在这里跳过，报错留给 `assertDslEntry`
  //（它的文案点名 fromCordis，比「没有可构造的实现」更能指路）。
  const declared = options.providers.flatMap((entry) => {
    const impl = entryOfOrUndefined(entry);
    return impl === undefined ? [] : [impl];
  });
  // 按 scope 分两份：带 scope 的行**不装应用根**，交给宿主在它指定的 ctx 上装（agent 域就是每个
  // agent 的 `agentCtx`）。清单顺序就是同一 scope 下的装配顺序。
  const scoped = options.providers.flatMap((entry) => {
    const scope = scopeOfEntry(entry);
    return scope === undefined
      ? []
      : [{ scope, provider: entryOf(entry), config: configOf(entry) }];
  });
  const entries: ProviderList = [
    ...options.providers.filter((entry) => scopeOfEntry(entry) === undefined),
    // 装行能力本身是装配器的产物，不在调用方的清单里：只有没显式给替身时才追加。
    ...(declared.includes(ScopedRows)
      ? []
      : [
          {
            provide: ScopedRows,
            useValue: new ScopedRowsDefault(scoped, instances, multi),
          },
        ]),
    // 默认条目只在清单里**没有**该令牌时追加：装配面要替换（测试替身、`without`）时以清单为准。
    ...(declared.includes(Debugger)
      ? []
      : [
          { provide: Debugger, useValue: new DebuggerDefault(() => snapshot) },
        ]),
    // cordis 的 logger 是原生属性，不是可构造的上游类：直接把它接到契约上。
    ...(declared.includes(Logger)
      ? []
      : [{ provide: Logger, useValue: propertyOf(ctx, "logger") }]),
  ];
  const rowState: { name: string; state: "started" | "failed"; reason?: string }[] = [];
  const rows: Array<{
    readonly name: string;
    readonly token: object;
    readonly instance: Lifecycle & object;
  }> = [];

  // 一、构造实例并登记。依赖此刻还是占位，不读。
  for (const [index, entry] of entries.entries()) {
    // 空条目来自 `provide*()` 的返回值被展平时的空洞：这里点名位置，比在下游报「令牌没有声明」省一轮排查。
    if (entry === undefined || entry === null) {
      throw new Error(
        `装配清单第 ${index} 项是空条目（${String(entry)}）：检查 ` +
          `provide*() 的返回值里是否混进了 undefined`,
      );
    }
    assertDslEntry(entry);
    // `entryOf` 内部先看插件标记、再看 `provide`：两条来源都在它一处收口。
    const impl = entryOf(entry);
    // 令牌为空：条目形态不完整（常见于 `{ provide: undefined }` 或 `configure(X)` 的 X 为空）。
    if (impl === undefined || impl === null) {
      const keys =
        entry !== null && typeof entry === "object" ? Object.keys(entry).join(",") : typeof entry;
      throw new Error(
        `装配清单第 ${index} 项没有令牌（条目形态：${keys}）：检查 provide / configure 的目标是否为空`,
      );
    }
    const meta = tokenMetaOf(impl);
    // 宿主已经提供了这一行（同一份服务已在 ctx 上）：不重复注册，直接用宿主那份。
    if (!meta.multi && hosted(meta)) continue;
    const instance = instantiate(entry, impl);
    if (meta.multi) {
      const list = multi.get(meta.token) ?? [];
      list.push(instance);
      multi.set(meta.token, list);
    } else {
      instances.set(meta.token, instance);
      // 适配行的契约面由上游插件发布（`mount` 之后才拿到），此刻不抢先注册。
      const adapted = propertyOf(instance, kAdapted) === true;
      if (!adapted) {
        // 服务注册走 cordis 自己的 store：派生名 + （声明过的话）上游别名。
        const store = reflectOf(ctx);
        // 服务名就是 `meta.name`：契约写 `@Injectable({ name })` 时它是上游名，不写时是 `zephyr-*` 派生名。
        // 上游按驼峰读（`ctx.sessionPersistence`）能拿到，是因为那些契约的 `name` 就是驼峰名——不再有第二份别名。
        methodOn(store, "provide")(meta.name, instance);
      }
    }
    rows.push({
      name: rowNameOf(impl),
      token: tokenObjectOf(meta.token),
      instance: lifecycleOf(instance),
    });
  }

  // 一·五、预检：所有必需注入必须都有提供者。放在任何 onInit 之前——失败时不留半个应用。
  for (const instance of [...instances.values(), ...[...multi.values()].flat()]) {
    assertResolvable(instance, instances, hosted);
  }

  // 二、按**依赖序**逐行装配：填充注入 → onInit → 绑定契约面。
  //
  // 顺序由 `inject` 声明决定，不由清单写法决定：提供者必须排在消费者之前。清单顺序只作为
  // 同层次序的稳定基准（拓扑排序保持它）。环依赖不报错（保持原序），因为有些上游服务是
  // "按名字读"、框架看不到它的依赖边。
  //
  // 必须是逐行而不是「全填完再挂」：适配行的契约面在它自己的 onInit（`mount`）之后才拿到，
  // 后面的行在前面的行 onInit 之后注入，才拿得到上游面而不是空壳。
  // **空清单**与"缺某个提供者"是两件事：前者是"没有任何行被装配"，此时不该报
  // "没有提供者：xxx"——那会把排查引到令牌上。
  if (rows.length === 0) {
    throw new Error("前端装配清单为空：没有装配任何行");
  }
  const fibers: Array<{ dispose(): Promise<void> }> = [];
  try {
    for (const row of orderByDependencies(rows)) {
      const { instance } = row;
      const state: { name: string; state: "started" | "failed"; reason?: string } = {
        name: row.name,
        state: "started",
      };
      rowState.push(state);
      try {
        // 「装一行」：填充注入（查令牌表）→ 包 fiber → 事件字段绑本行 ctx → `onInit`。
        fibers.push(
          await mountInstance(ctx, row.name, instance, (meta, mode) =>
            mode === "all"
              ? (multi.get(meta.token) ?? [])
              : (instances.get(meta.token) ?? hostedValue(meta)),
          ),
        );
      } catch (error) {
        if (error instanceof Error) state.reason = error.message;
        throw error;
      }
      bindFace(row, instances);
      // 这一行可能在 mount 里按名字发布了服务（`ctx.reflect.provide`）：立刻采纳，
      // 后面几行的注入才拿得到。
      adoptNamedServices(ctx, instances);
    }
  } catch (error) {
    const failed = rowState.at(-1);
    if (failed !== undefined) failed.state = "failed";
    snapshot = {
      rows: rowState,
      names: [...instances.keys()].map(nameOf),
      tokens: [...instances.keys()].map(tokenNameOf),
    };
    for (const fiber of [...fibers].toReversed()) await fiber.dispose();
    throw error;
  }
  // 上游行按名字发布的服务（没有对应行、只有令牌的，如 `sidebarRightTabs`）在这里补进令牌表。
  adoptNamedServices(ctx, instances);
  snapshot = {
    rows: rowState,
    names: [...instances.keys()].map(nameOf),
    tokens: [...instances.keys()].map(tokenNameOf),
  };

  return {
    ctx,
    get<T>(token: TokenClass<T>): T {
      // 按**令牌的元数据**查：契约与实现类指向同一个 `meta.token`（显式 `InjectionToken` 时是那个
      // 令牌对象，不是契约类本身）。
      const found = instances.get(tokenMetaOf(token).token);
      if (found === undefined) {
        throw new Error(`没有提供者：${tokenMetaOf(token).name}（装配清单里没有它）`);
      }
      return tokenValueOf(found, token);
    },
    tryGet<T>(token: TokenClass<T>): T | undefined {
      const found = instances.get(tokenMetaOf(token).token);
      return isTokenValueOf(found, token) ? found : undefined;
    },
    getAll<T>(token: TokenClass<T>): T[] {
      return tokenListOf(multi.get(tokenMetaOf(token).token) ?? [], token);
    },
    async dispose(): Promise<void> {
      // 逆序卸载：cordis 按 fiber 的相反顺序收尾，onDispose 在依赖仍可读时执行。
      for (const fiber of [...fibers].toReversed()) await fiber.dispose();
      // 只拆自己建的根：ctx 是调用方传进来的（宿主树）就留给宿主。
      if (ownsCtx) await ctx.fiber.dispose();
    },
  };
}

/**
 * 单行装配：实例化一个 Provider、按它的字段注入从 ctx 取依赖、挂 `onInit`。
 *
 * 带 `kProvider` 标记的插件条目（`PluginProviderEntry`）用它，per-agent 装配也用它（`AgentScopedRows.install`）；它与
 * `bootstrapApplication` 的多行装配走**同一个** `mountInstance`——注入怎么填、事件绑哪个 ctx、
 * `onInit` 何时跑，只有一处实现。
 * @param ctx - 装到哪个 ctx（行 ctx 的父）。
 * @param provider - Provider 类。
 * @param config - 行配置（经 `Config` 规范化后交给构造函数）。
 * @returns 实例与卸载函数。
 */
export async function mountRow(
  ctx: Context,
  provider: ProviderImpl,
  config?: unknown,
): Promise<{ readonly instance: unknown; dispose(): Promise<void> }> {
  const instance = createRow(provider, config);
  const mounted = await mountInstance(
    ctx,
    rowNameOf(provider),
    instance,
    // 单行装配没有令牌表：依赖从**装它的那个 ctx** 上读（per-agent 时就是 agent 的 scope，
    // 读得到根上发布的服务，也读得到这个 agent 自己那层）。
    // 先按**上游别名**取（上游行按驼峰发布，如 `tools`），没有再回落到我们的派生名。
    (meta) => {
      // cordis 的 logger 是原生属性、不是服务：与多行装配一样，直接把 ctx.logger 接到契约上。
      if (meta.name === "logger") return propertyOf(ctx, "logger");
      return storeReaderOf(ctx)(meta.name, false);
    },
  );
  return { instance, dispose: () => mounted.dispose() };
}

/**
 * 按 Provider 的 `Config` 造一个行实例。
 *
 * 单行装配（`mountRow`）与 per-agent 装配共用它——「怎么把清单条目变成一个实例」只有一处。
 * @param provider - Provider 类。
 * @param config - 行配置（`Config` 规范化后交给构造函数）。
 * @returns 实例。
 */
function createRow(provider: ProviderImpl, config?: unknown): unknown {
  const normalizer = callableOf(provider, "Config");
  const normalized = normalizer === undefined ? config : normalizer(config);
  const ctor = concreteOf(provider);
  return normalized === undefined ? new ctor() : new ctor(normalized);
}

/**
 * 注入解析：给定令牌与注入形态，给出实例。
 *
 * 两种来源长在这里的签名里：多行装配从令牌表查（`instances` / `multi`），单行装配从 ctx 读。
 * 「找不到」一律以 `undefined` 表达，报错由 `mountInstance` 统一抛（文案只有一份）。
 */
type RowResolver = (
  meta: ReturnType<typeof tokenMetaOf>,
  mode: "one" | "optional" | "all",
) => unknown;

/**
 * 装一行的**唯一实现**：填充注入 → 包一个 fiber → 事件字段绑本行 ctx → `onInit`。
 *
 * 两件事必须绑在一起：注入要查**装配器手里的那份表**（多行装配才有），事件要绑**这一行自己
 * 的 ctx**（`EventEmitter` 的 `bus` 就是它）——后者决定订阅落在哪个 scope：装进 `agentCtx` 的行，
 * 订阅就落在这个 agent 上，不需要谁显式把 ctx 传下去。
 * @param parent - 行的父 ctx（`ctx.plugin` 的接收者）。
 * @param name - 行名（诊断与 fiber 名）。
 * @param instance - 行实例（已构造）。
 * @param resolve - 注入解析。
 * @returns 卸载面。
 */
async function mountInstance(
  parent: RowHost,
  name: string,
  instance: unknown,
  resolve: RowResolver,
): Promise<{ dispose(): Promise<void> }> {
  fillRow(instance, resolve);
  const lifecycle = lifecycleOf(instance);
  // 每一行都包一个 fiber：即使没有 `onInit`，`onDispose` 也要由 cordis 的卸载顺序管。
  const fiber = parent.plugin({
    name,
    apply: async (child: CordisContext) => {
      // 行 ctx 顺手记下**装它的那个 ctx**：事件绑行 ctx（scope 精确到这一行），适配行注册服务时用父 ctx
      // 当 owner fiber（同 scope 的兄弟行才读得到，见 `kRowOwner`）。
      const row = appContextOf(child).extend({ [kRowOwner]: parent });
      // 事件作为**字段**时也要拿到本行 ctx：`@Injectable()` 的类上写
      // `readonly flush$ = new SessionFlush()`，`onInit` 不会自己跑——在这里统一绑定。
      bindEvents(instance, row);
      await lifecycle.onInit?.(row);
      return typeof lifecycle.onDispose === "function" ? () => lifecycle.onDispose?.() : undefined;
    },
  });
  try {
    await fiber;
  } catch (error) {
    await disposeOf(fiber)();
    throw error;
  }
  return { dispose: disposeOf(fiber) };
}

/** 装一行的那个 ctx（本文件只用到 `plugin`）。 */
interface RowHost {
  plugin(plugin: unknown): unknown;
}

/**
 * 把实例上的注入占位换成真实服务。
 * @param instance - 实例。
 * @param resolve - 注入解析。
 */
function fillRow(instance: unknown, resolve: RowResolver): void {
  if (!isRecord(instance)) return;
  for (const key of Object.keys(instance)) {
    const placeholder = injectPlaceholderOf(instance[key]);
    if (placeholder === undefined) continue;
    // 令牌为空/未声明时点名**哪个字段**：否则只看到「令牌没有声明」，还得回去猜实例。
    let meta: ReturnType<typeof tokenMetaOf>;
    try {
      meta = tokenMetaOf(placeholder.token);
    } catch (error) {
      throw new Error(`${messageOf(error)}\n  字段：${instance.constructor.name}.${key}`, {
        cause: error,
      });
    }
    assertShape(meta, placeholder.mode, instance);
    const resolved = resolve(meta, placeholder.mode);
    if (resolved === undefined && placeholder.mode === "one") {
      // 报错要用**原始 label**（`ConfigForms` / Symbol 的 key），只打派生名（`config-forms`）会让人
      // 以为是字面量拼写、在源码里搜不到；注册名与上游别名不同才补打。
      const where = `${instance.constructor.name} 的 ${key}`;
      // 先打**注册名**（服务名，与上游行提供的一致），行名放后面：排查时要搜的是服务名。
      const lines = [
        meta.name === meta.label
          ? `没有提供者：${meta.name}（${where} 需要它）`
          : `没有提供者：${meta.name}（行名 ${meta.label}；${where} 需要它）`,
      ];
      throw new Error(lines.join("\n"));
    }
    instance[key] = resolved;
  }
}

/**
 * 事件字段绑到这一行的 ctx 上。
 * @param instance - 行实例。
 * @param ctx - 本行的 ctx（`ctx.plugin` 给的子 ctx）。
 */
function bindEvents(instance: unknown, ctx: Context): void {
  if (!isRecord(instance)) return;
  for (const key of Object.keys(instance)) {
    const value = instance[key];
    if (value instanceof EventEmitter) value.onInit(ctx);
  }
}

/**
 * 按 `inject` 声明做拓扑排序：提供者排在消费者之前，同层次序沿用清单顺序。
 *
 * 只看"清单内互相注入"的边；上游按名字读服务的依赖框架看不到，只能靠清单顺序或 `rowConfig` 的显式声明。
 * @param rows - 清单里的行（原序）。
 * @returns 排好序的行。
 */
function orderByDependencies<Row extends { readonly token: object; readonly instance: object }>(
  rows: readonly Row[],
): Row[] {
  const byToken = new Map<object, Row>();
  for (const row of rows) byToken.set(row.token, row);
  const ordered: Row[] = [];
  const state = new Map<Row, "visiting" | "done">();

  const visit = (row: Row): void => {
    const current = state.get(row);
    if (current === "done") return;
    // 环：保持原序（不报错），由运行期暴露。
    if (current === "visiting") return;
    state.set(row, "visiting");
    for (const token of requiredTokensOf(row.instance)) {
      const provider = byToken.get(token);
      if (provider !== undefined && provider !== row) visit(provider);
    }
    state.set(row, "done");
    ordered.push(row);
  };

  for (const row of rows) visit(row);
  if (process.env["ZEPHYR_DEBUG_ORDER"] === "1") {
    console.error(
      "[order] " +
        ordered
          .map((row) => rowNameOf(row.instance.constructor))
          .filter((name) => /session|workspace|layout|status/i.test(name))
          .join(" → "),
    );
  }
  return ordered;
}

/**
 * 一个实例上要**按依赖序等**的令牌（必需 + 可选）。
 *
 * `optional` 也进这张表：它的语义是"可能**没有提供者**"，不是"可以不按依赖序"。
 * 漏掉它的代价是消费者排到适配行之前、拿到适配行的**空壳**——上游面在 `mount` 之后才绑上，
 * 于是运行期 `xxx.list is not a function`（真机上 `skill.list` 就这么炸过）。
 * 没有提供者时不产生依赖边（`byToken` 里找不到），所以"可以没有"这条语义不受影响。
 * @param instance - Provider 实例。
 * @returns 令牌列表。
 */
function requiredTokensOf(instance: object): object[] {
  const tokens: object[] = [];
  for (const key of Object.keys(instance)) {
    const placeholder = injectPlaceholderOf(propertyOf(instance, key));
    // `all`（多值）不进这里：它对应多行，\`byToken\` 是单值表，排序另有语义。
    if (placeholder === undefined || placeholder.mode === "all") continue;
    // **令牌要归一**：占位里存的是 `inject()` 收到的那个类，而实现类继承契约时两者不同一个对象
    // （`inject(XxxDefault)` 的令牌是构造函数，行表里记的是它继承来的契约令牌）。不归一时这条依赖边
    // 找不到，消费者会排到提供者之前——症状是「onInit 之前被调用」这种装配顺序错。
    tokens.push(tokenMetaOf(placeholder.token).token);
  }
  return tokens;
}

/**
 * 适配行的契约面在它 onInit 之后才拿到：把契约值换成上游发布的服务。
 * @param row - 刚挂完的那一行。
 * @param instances - 令牌值表。
 */
function bindFace(
  row: { readonly name: string; readonly token: object; readonly instance: Lifecycle & object },
  instances: Map<object, unknown>,
): void {
  // 两个标记与契约面都挂在实例的 symbol 键上（`fromCordis` 写的）：按名字读，判过再用。
  const adapted = propertyOf(row.instance, kAdapted);
  const mounted = propertyOf(row.instance, kMounted);
  // 适配行忘了 `mount`：契约面一直是空壳，报错会漂到消费方（`undefined is not a function`）。
  // 与"上游本来就不发布服务"（副作用插件）区分开：后者 mount 过，只是 `kFace` 为空。
  if (adapted === true && mounted !== true) {
    throw new Error(
      `适配行 ${row.name} 没有 mount 上游插件：契约面为空。` +
        "`onInit(ctx)` 里要 `await this.mount(ctx, config, deps)`",
    );
  }
  const face = propertyOf(row.instance, kFace);
  if (face === undefined) return;
  // 只更新令牌表，**不**按契约名补注册：上游已经用它自己的名字发布过这个服务，
  // 同一个实例挂两个名字会让按名字枚举的消费方（typert gateway）看到"不一致的绑定"。
  instances.set(row.token, face);
}

/**
 * 上游按名字发布的服务，若有同名令牌就补进令牌表。
 *
 * 有些能力没有对应的行（上游行在自己的 `apply` 里 `ctx.reflect.provide(name, …)`），
 * 消费侧却按令牌注入。这里扫一遍 cordis store，把「名字 → 令牌」对上。
 * @param ctx - 根 ctx。
 * @param instances - 令牌值表。
 */
function adoptNamedServices(ctx: CordisContext, instances: Map<object, unknown>): void {
  const store = propertyOf(reflectOf(ctx), "store");
  if (!isObjectLike(store)) return;
  // `ReflectService.store` 是 symbol-keyed：`Object.values` 只枚举字符串键，永远拿不到东西。
  const entries = Reflect.ownKeys(store).map((key) => recordOrUndefined(propertyOf(store, key)));
  for (const impl of entries) {
    if (impl === undefined || typeof impl.name !== "string") continue;
    const token = tokenNamed(impl.name);
    if (token !== undefined && !instances.has(token)) instances.set(token, impl.value);
  }
}

/**
 * 这条清单条目声明的装配 scope（没有 scope 就是应用根）。
 *
 * **只认得出形态的条目**：认不出的（裸 cordis 插件、乱塞的对象）一律 `undefined`——它们该由
 * `assertDslEntry` 用「必须经 fromCordis() 包成 Provider」那条文案报出来，不能在半路先崩。
 * @param entry - 清单条目。
 * @returns 声明的 scope，或 `undefined`（应用根）。
 */
function scopeOfEntry(entry: ProviderEntry): symbol | undefined {
  // 不是令牌的条目（事件字段、值条目以外的对象）没有 scope 概念：不取元数据，交给 `assertDslEntry` 报。
  if (typeof entry === "function") {
    return hasTokenMeta(entry) ? tokenMetaOf(entry).scope : undefined;
  }
  if (entry === null || typeof entry !== "object") return undefined;
  if (providerOfPlugin(entry) !== undefined) {
    const impl = entryOf(entry) as object;
    return hasTokenMeta(impl) ? tokenMetaOf(impl).scope : undefined;
  }
  if (!("provide" in entry)) return undefined;
  const provided = (entry as { readonly provide: object }).provide;
  return hasTokenMeta(provided) ? tokenMetaOf(provided).scope : undefined;
}

/**
 * 装配清单只收 DSL 形态：Provider 类、`{ provide }` 条目、带 `kProvider` 标记的插件条目（`PluginProviderEntry`）。
 *
 * 裸 cordis 插件（`{ name, apply }`）必须先用 `fromCordis()` 包成 Provider——否则它的
 * 依赖、生命周期、契约面都不在我们的类型与静态检查范围内，等于绕过 DSL 自己拼装配。
 * @param entry - 清单条目。
 */
function assertDslEntry(entry: ProviderEntry): void {
  if (typeof entry === "function") return;
  if (entry !== null && typeof entry === "object") {
    if (providerOfPlugin(entry) !== undefined) return;
    if ("provide" in entry) return;
    const name = (entry as { name?: unknown }).name;
    throw new Error(
      `装配清单里出现了未转换的 cordis 插件${typeof name === "string" ? `（"${name}"）` : ""}：` +
        "上游插件用 fromCordis() 包成 Provider（本包没有 toCordis() 这个行入口工厂）",
    );
  }
  throw new Error(`装配清单里有无法识别的条目：${String(entry)}`);
}

/**
 * 令牌对应的 cordis 服务名。
 * @param token - 契约。
 * @returns 服务名。
 */
function nameOf(token: object): string {
  return tokenMetaOf(token).name;
}

/**
 * 令牌的类名（诊断里给人看的那份）。
 * @param token - 契约。
 * @returns 类名或 `InjectionToken` 的名字。
 */
function tokenNameOf(token: object): string {
  const named = (token as { name?: string }).name;
  return named === undefined || named === "" ? tokenMetaOf(token).name : named;
}

/**
 * 实例化一个条目。
 * @param entry - 清单条目。
 * @param impl - 条目背后的 Provider 类（值 / 工厂条目用不到）。
 * @returns 实例。
 */
function instantiate(entry: ProviderEntry, impl: ProviderImpl): unknown {
  if (typeof entry === "object" && entry !== null && "useValue" in entry) return entry.useValue;
  if (typeof entry === "object" && entry !== null && "useFactory" in entry)
    return entry.useFactory(undefined);
  const ctor = concreteOf(impl);
  const normalizer = callableOf(impl, "Config");
  const raw = configOf(entry);
  const normalized = normalizer === undefined ? raw : normalizer(raw ?? {});
  return normalized === undefined ? new ctor() : new ctor(normalized);
}

/**
 * 只校验：每个必需注入都能在这个清单里找到提供者（不改任何值）。
 * @param instance - 实例。
 * @param instances - 单值服务表。
 * @param multi - 多值服务表。
 */
function assertResolvable(
  instance: unknown,
  instances: ReadonlyMap<object, unknown>,
  hosted: (meta: ReturnType<typeof tokenMetaOf>) => boolean = () => false,
): void {
  if (!isRecord(instance)) return;
  for (const key of Object.keys(instance)) {
    const placeholder = injectPlaceholderOf(instance[key]);
    if (placeholder === undefined) continue;
    // 令牌为空/未声明时点名**哪个字段**：否则只看到「令牌没有声明」，还得回去猜实例。
    let meta: ReturnType<typeof tokenMetaOf>;
    try {
      meta = tokenMetaOf(placeholder.token);
    } catch (error) {
      throw new Error(`${messageOf(error)}\n  字段：${instance.constructor.name}.${key}`, {
        cause: error,
      });
    }
    assertShape(meta, placeholder.mode, instance);
    // 值令牌可能由上游在 mount 期按名字发布：预检放行，留给该行激活时的填充检查。
    if (isValueToken(meta.token)) continue;
    if (placeholder.mode === "one" && !instances.has(meta.token) && !hosted(meta)) {
      const names = [...instances.keys()].map((token) => nameOf(token)).join(", ");
      throw new Error(
        `没有提供者：${meta.name}（${instance.constructor.name} 需要它）\n  装配里现有：${names}`,
      );
    }
  }
}

/**
 * 注入形态校验：multi 令牌只能用 `inject.all`，单值令牌不能用 `inject.all`。
 * @param meta - 令牌元数据。
 * @param mode - 注入形态。
 * @param instance - 用错的实例（用于报错定位）。
 */
function assertShape(meta: ReturnType<typeof tokenMetaOf>, mode: string, instance: object): void {
  const isMulti = meta.multi;
  if ((mode === "all") !== isMulti) {
    throw new Error(
      `注入形态不对：${meta.name} 是${isMulti ? "" : "非"} multi 令牌，` +
        `${instance.constructor.name} 用了 ${mode === "all" ? "inject.all" : "inject"}；` +
        `multi 令牌用 inject.all，单值令牌用 inject`,
    );
  }
}

/**
 * 按 scope 分组的行：装配器交给宿主的装行能力。
 *
 * 行清单在装配期就固定了（Provider 自己声明的 scope），这里按 scope 分桶、按清单顺序装。
 * **注入查的是「这一层」的令牌表**（应用根现有条目 + 这一层已经装上的行）：按名字读不到适配行的
 * 服务（上游自己注册的名字与契约派生名不同），也读不到兄弟行刚装上的那一份——这正是多行装配
 * 一直用令牌表的原因。同一个 ctx 上后装的行读得到先装的行的服务，与清单顺序同义。
 */
class ScopedRowsDefault extends ScopedRows {
  private readonly byScope = new Map<
    symbol,
    Array<{ provider: ProviderImpl; config?: unknown }>
  >();

  constructor(
    rows: readonly {
      readonly scope: symbol;
      readonly provider: ProviderImpl;
      readonly config?: unknown;
    }[],
    /** 应用根的令牌表（per-agent 行读得到根上的服务）。 */
    private readonly appInstances: ReadonlyMap<object, unknown>,
    private readonly appMulti: ReadonlyMap<object, unknown[]>,
  ) {
    super();
    for (const { scope, provider, config } of rows) {
      const bucket = this.byScope.get(scope) ?? [];
      bucket.push({ provider, config });
      this.byScope.set(scope, bucket);
    }
  }

  get scopes(): readonly symbol[] {
    return [...this.byScope.keys()];
  }

  async install(scope: symbol, ctx: Context): Promise<void> {
    const instances = new Map<object, unknown>(this.appInstances);
    const multi = new Map<object, unknown[]>(this.appMulti);
    for (const plan of this.byScope.get(scope) ?? []) {
      const instance = createRow(plan.provider, plan.config);
      const meta = tokenMetaOf(plan.provider);
      if (meta.multi) {
        const list = multi.get(meta.token) ?? [];
        list.push(instance);
        multi.set(meta.token, list);
      } else {
        instances.set(meta.token, instance);
      }
      const row = {
        name: rowNameOf(plan.provider),
        token: tokenObjectOf(meta.token),
        instance: lifecycleOf(instance),
      };
      await mountInstance(ctx, row.name, instance, (target, mode) =>
        mode === "all" ? (multi.get(target.token) ?? []) : instances.get(target.token),
      );
      // 适配行的契约面在 `onInit` 之后才有：立刻换进这一层的表，后面的行才拿得到。
      bindFace(row, instances);
    }
  }
}