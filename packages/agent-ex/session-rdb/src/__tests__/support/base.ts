// 测试装配的 **base**：真 cordis ctx + 一份行清单 → 装配面。
//
// 全 `support/` 只有这里 `new CordisContext`，也只有这里做「实例化 → 回填注入 → 绑事件字段 →
// 按派生名与上游别名发布 → onInit」。`host.ts` / `e2e-host.ts` / `e2e-client.ts`（各自的面）与
// `mountOnto`（本包的行清单）都是 `mountRows` 的薄封装：清单在调用方，装配只此一份。
//
// 为什么不用 `bootstrapApplication`：它总是**新起**一个 ctx，而 `src/__tests__` 的用例要先在同一个
// ctx 上挂自己的插件（`ctx.plugin(Storage)` / `SessionTurnOutline` / `new TokenMeter(ctx)`）
// 再把本包的行挂上去。两套装配的差别只有这一点，别的一律走这里。
import { mkdtemp, rm } from "node:fs/promises";
import { onTestFinished } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "@morlay/dsh-session/contract";
import { SessionStorePlugin } from "@morlay/dsh-session/server";
import {
  createSessionContext,
  type SessionTestContext as SessionDomainContext,
} from "@morlay/dsh-session/testing";
import { persistenceOf, queryOf } from "./impl.ts";
import { recordView } from "../../data/record.ts";
import { SessionProjectionRegistry } from "@morlay/dsh-session/server";
import { SessionProjectionStore, SessionQuery } from "@morlay/dsh-session";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import { AppEnv } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { bootstrapApplication } from "@morlay/zephyr";
import type { App, ProviderEntry, TokenClass } from "@morlay/zephyr";
import {
  SessionPersistenceRdb,
  SessionProjectionCacheRdb,
  SessionQueryRdb,
  SessionDerivedStateRdb,
  StorageTakeoverDefault,
  type RdbConfig,
} from "@morlay/session-rdb";

/** 会话域的测试 ctx（`@morlay/dsh-session/testing` 的那一份，本包按它的面取用）。 */
/**
 * 装配出来的 ctx：真 cordis `Context`，加上**装配之后确认过**的那几个服务。
 *
 * 类型面就是 `SessionTestContext`（会话域的 testing 面已经把 `sessions` / `sessionPersistence` /
 * `sessionQuery` / `sessionProjections` 挂好了，本仓也不 `declare module`）：本包不再另抄一份
 * 加宽面——抄一份就得多一次断言，而且两边会各自漂。这里能声明的只有**时间**：这些成员由装配产生，
 * 所以它是 {@link mountedContextOf} 的产物，不是 `createCtx` 的返回类型。
 */
export type SessionTestContext = SessionDomainContext;

export type MountedContext = SessionTestContext & {
  // 这两格的类型是**本包那份实现**（`backend` / `createAndAppend` / `preparedSessionCacheSize` 只在
  // 实现类上，契约面没有）；它们是装配的产物，由 {@link mountedContextOf} 按 `instanceof` 判过一次。
  readonly sessionPersistence: SessionPersistenceRdb;
  readonly sessionQuery: SessionQueryRdb;
  // cordis 的 root fiber：`ctx.plugin(...)` 的返回值本来就在这个对象上（`fiber` 是属性不是方法），
  // 只是 `vendor/**` 不进 program 时那份 `declare module` 增强看不见。
  readonly fiber: { dispose(): Promise<void> };
};

/** 一份行：Provider 类，或直接给值（`{ provide: 令牌, useValue }`）。 */
export type RowEntry =
  | (new (config?: never) => unknown)
  // `provide` 收成**令牌面**（`TokenClass<unknown>`）而不是 `object`：这一位只放令牌，
  // 放错东西（实例、字面量）时当场报错；令牌具体是什么由契约自己管，这里不需要知道。
  | { readonly provide: TokenClass<unknown>; readonly useValue: unknown };

// 一条清单条目的令牌（类条目就是它自己；对象条目取 `provide`；没有就 `undefined`）。
function entryProvideOf(entry: ProviderEntry | RowEntry): unknown {
  if (typeof entry === "function") return entry;
  return recordView(entry)?.["provide"];
}

/** `mountRows` 的选项。 */
export interface MountRowsOptions {
  /** 数据根（`AppEnv.dataDir`）。省略时开一个临时目录，随 `dispose` 删掉。 */
  readonly dataDir?: string;
  /**
   * 挂到**已有的** ctx 上（调用方先挂了自己的插件）。省略时新起一个。
   *
   * 收的是**装配前**的 ctx（`createCtx()` 的产物）：那几个服务的成员由本函数装配后确认，
   * 所以入参不该已经是 {@link MountedContext}。用例要在持久化行之前 `ctx.plugin(Storage)` 这类场景走它
   * ——同一条装配路径，不是第二套。
   */
  readonly ctx?: SessionTestContext;
  /**
   * 每行的 config：**条目数组**（`[{ provide: 行, config }]`），不是 `Map`。
   *
   * 为什么不是 `Map<ProviderImpl, unknown>`：`Map` 是同态映射，`get(entry)` 会把 `entry` 的具体类型丢掉，
   * 值类型于是没法与键关联（`DeepPartial<ConfigOf<P>>` 落不上）；条目数组让 `provide` 与 `config` 天然配对，
   * 装配面（`ProviderEntry`）本来就是那个形状。省略的行拿 `undefined`，由它自己的 `Config` 补默认值。
   */
  readonly config?: RowList;
  /**
   * 建行**之前**就发布的服务（值条目，排在清单最前）：给「消费行在装配期注入它」的替身用例。
   *
   * 写法就是装配清单本身的写法（`{ provide: 令牌, useValue }`）——测试不拼服务名、也不碰令牌表：
   * 名字由装配器按令牌算，`@Injectable({ name })` 的别名也由它一并发布。
   */
  readonly services?: RowList;
}

/** `mountRows` 收的清单：本包的窄条目，或装配器自己的条目（`clientWithTransport` / `provide*` 的产物）。 */
export type RowList = readonly (RowEntry | ProviderEntry)[];

/**
 * 一份装配：ctx、数据根、装配器本身，以及持有句柄。
 *
 * `ctx` 是**会话测试面**而不是 {@link MountedContext}：`mountRows` 的清单有两份（宿主半装本包的行、
 * 浏览器半只装前端行），本包那四个服务只在宿主半那一份里成立。宿主半的装配点（{@link mountOnto}）
 * 才收紧到 `MountedContext`。
 */
export interface MountedRows {
  readonly ctx: SessionTestContext;
  /**
   * 装配器本身（`get` / `tryGet` / `dispose`）。
   *
   * 给「要把这份装配当 `App` 交给双端工厂」的场景：`clientWithTransport(app, …)` /
   * `hostInvokerOf(app)` 收的都是 `App`，测试支撑不该再造一个平行形状。
   *
   * 卸载仍走本接口的 `dispose`（它顺带删临时数据根），不要直接 `app.dispose()`。
   */
  readonly app: App;
  /** 数据根。`bootstrapApplication` 的 `App` 没有这个字段，所以是可选的（旧 `mountRows` 才有）。 */
  readonly dataDir?: string;
  /** 按令牌取服务；没装配过就是装配错误（这里抛，不返回 `undefined`）。 */
  get<T>(token: TokenClass<T>): T;
  /** 同上，没有给 `undefined`。 */
  tryGet<T>(token: TokenClass<T>): T | undefined;
  /** 逆序跑 `onDispose`，再删掉自己开的数据根。 */
  readonly dispose: () => Promise<void>;
}

/**
 * 等价于源 spec 的 `const ctx = new Context();`：**唯一**一处真 cordis ctx。
 *
 * 用直接构造（`new SessionStore(ctx)` 在构造里注册 `sessions`）而不是 `ctx.plugin`：后者异步生效，
 * 而用例在下一行就要 `ctx.sessions.create(...)`。
 *
 * 返回的就是会话域 testing 面交出来的那份 ctx（同一份 `sessions` 保证）：本包**不再**加宽它——
 * 装配之后那几个服务由 {@link mountedContextOf} 确认，所以这里断言不出话。
 * @param options - `sessions: false` 给「会话存储由别人装」的场景（`mountLoopTestDependencies`
 *   会 `ctx.plugin(SessionStore)`；先注册一次就是同名重复注册）。
 * @returns 带 `sessions` 与 `get` / `provide` 类型面的 cordis ctx。
 */
export function createCtx(options: { readonly sessions?: boolean } = {}): SessionTestContext {
  return createSessionContext(options);
}

/**
 * 把一个「已经是会话测试 ctx」的值按它的面判一次（套件回调交回来的 ctx 走这条）。
 *
 * 为什么要过这一判：套件把 ctx 收成 `unknown`（调用方的 ctx 往往比它更宽），而装配点要的是
 * 会话域的测试面。判据落在**用得到的那几格**上（`sessions` 在、cordis 那四个口在），判过即收窄。
 * @param value - 待判的值。
 * @returns 同一个值，按 {@link SessionTestContext} 看。
 * @throws 它不像会话测试 ctx（缺 `sessions` 或缺 cordis 的 get / provide / plugin / effect）。
 */
export function sessionTestContextOf(value: unknown): SessionTestContext {
  if (!isSessionTestContextFace(value)) {
    throw new TypeError("[session-rdb test] 交回来的 ctx 不是会话测试 ctx（缺 sessions 或 cordis 的四个口）");
  }
  return value;
}

/**
 * 判据：值能当会话测试 ctx 用。
 * @param value - 候选值。
 * @returns 能不能当 {@link SessionTestContext} 用。
 */
function isSessionTestContextFace(value: unknown): value is SessionTestContext {
  if (typeof value !== "object" || value === null) return false;
  const context = ["get", "provide", "plugin", "effect"].every(
    (name) => typeof Reflect.get(value, name) === "function",
  );
  return context && Reflect.get(value, "sessions") !== undefined;
}

/**
 * 装配点（两份清单都走）要确认的那两格：`sessions` 在、cordis 的 `fiber` 在。
 * @param ctx - 装配用的那个 cordis ctx。
 * @returns 同一个 ctx，按 {@link SessionTestContext} 看。
 * @throws `sessions` 或 `fiber` 不在（装配没跑完，或没装会话存储那一行）。
 */
function sessionAssemblyOf(ctx: SessionTestContext): SessionTestContext {
  const fiber: unknown = Reflect.get(ctx, "fiber");
  if (Reflect.get(ctx, "sessions") === undefined || typeof recordView(fiber)?.["dispose"] !== "function") {
    throw new Error("[session-rdb test] 装配没跑完：ctx 上缺 sessions 或 fiber");
  }
  return ctx;
}

/**
 * 宿主半的装配点：本包那四个服务（`sessionPersistence` / `sessionQuery` / 派生状态 / 投影注册表）都在。
 * @param ctx - `mountRows` 交回来的 ctx。
 * @param app - 装配器（按令牌取服务）。
 * @returns 同一个 ctx，按 {@link MountedContext} 看。
 * @throws 四个服务有一个没装上（消息里点出是哪一个）。
 */
function mountedContextOf(ctx: SessionTestContext, app: App): MountedContext {
  // 五行都在装配里（缺了就抛带服务名的错）：这是「装配装全了」的判据，不是类型体操。
  serviceOf(app, SessionPersistence, persistenceOf, "sessionPersistence");
  serviceOf(app, SessionQuery, queryOf, "sessionQuery");
  serviceOf(app, SessionDerivedStateRdb, identity, "sessionDerivedState");
  serviceOf(app, SessionProjectionStore, identity, "sessionProjections");
  // 会话存储走的是 ctx：`createCtx` 已经装过它，装配器因此**跳过**这一条值条目（宿主已有的服务不重复
  // 注册），令牌表里就没有它——只能按 ctx 那一格判。
  if (Reflect.get(ctx, "sessions") === undefined) {
    throw new Error("[session-rdb test] 装配里没有 sessions：会话存储那一行不在清单里");
  }
  if (!isMountedContext(ctx)) {
    throw new Error(
      "[session-rdb test] 装配出来的 ctx 不是本包那份（sessionPersistence / sessionQuery / fiber 缺一）",
    );
  }
  return ctx;
}

/**
 * 判据：这几个成员在（`instanceof` 收窄，不是断言）。
 *
 * `fiber` 是 cordis 的普通属性（不是方法），本仓 program 里那份 `declare module` 增强看不见它，
 * 所以按反射判「有个能 dispose 的对象」。
 * @param value - 装配过的 ctx。
 * @returns 能不能当 {@link MountedContext} 用。
 */
function isMountedContext(value: SessionTestContext): value is MountedContext {
  const fiber: unknown = Reflect.get(value, "fiber");
  return (
    value.sessionPersistence instanceof SessionPersistenceRdb &&
    value.sessionQuery instanceof SessionQueryRdb &&
    typeof recordView(fiber)?.["dispose"] === "function"
  );
}


/**
 * 取到的值原样交回（装配这一步只确认「它在」，不改写它）。
 * @param value - 取到的服务。
 * @returns 同一个服务。
 */
function identity<T>(value: T): T {
  return value;
}


/**
 * 按令牌取一个服务，并按实现面判一次。
 * @param app - 装配器。
 * @param token - 契约令牌。
 * @param face - 值 → 实现面（取不到那一份实现时抛）。
 * @param service - 服务名（报错时点出来）。
 * @returns 那个服务的实现面。
 * @throws 服务没装上，或装上的不是那个实现。
 */
function serviceOf<T>(app: App, token: TokenClass<T>, face: (value: T) => T, service: string): T {
  const found = app.tryGet(token);
  if (found === undefined) {
    throw new Error(`[session-rdb test] 装配里没有 ${service}：这一行不在清单里`);
  }
  try {
    return face(found);
  } catch (cause) {
    throw new Error(`[session-rdb test] 装配出来的 ${service} 不是本包那份实现`, { cause });
  }
}


/**
 * 起一份装配：按清单顺序逐行「实例化 → 回填注入 → 绑事件字段 → 发布 → onInit」。
 *
 * 顺序即依赖：行必须排在它的提供者之后。同名服务已存在时不覆盖（`publish` 的规矩），
 * 于是「调用方已经装过的那一行」不会被顶掉。
 * @param rows - 行清单（Provider 类或 `useValue` 条目）。
 * @param options - 数据根、已有 ctx、每行 config、建行前的服务前置。
 * @returns 装配面；`dispose` 逆序跑 `onDispose` 并删掉自己开的数据根。
 */
export async function mountRows(
  rows: RowList,
  options: MountRowsOptions = {},
): Promise<MountedRows> {
  const owned = options.dataDir === undefined;
  const dataDir = options.dataDir ?? (await mkdtemp(join(tmpdir(), "better-session-spec-")));
  // 自己开的数据根绑到**本用例**：测试结束（含失败）就删，不留模块级清单等 afterAll 收。
  if (owned) onTestFinished(() => rm(dataDir, { recursive: true, force: true }));
  // 运行环境实例在**建行之前**造好：`AppEnv` 的字段在构造时求值，值条目随清单一起进装配。
  const appEnv = createTestingAppEnv({ root: dataDir });

  // 清单决定装什么：`sessions` 由清单里的会话存储行注册，这里不预先顶一份。
  const ctx = options.ctx ?? createCtx({ sessions: false });
  // `logger` 也是 ctx 上的成员（cordis 行按它挂）：直接反射读，不必先断言成另一个形状。
  publish(ctx, "logger", Reflect.get(ctx, "logger"));

  // 装配只有一处实现：`bootstrapApplication`（传入已有 ctx，不另起一棵树）。
  // 测试曾经平行实现过一套「实例化 → 回填注入 → 发布 → onInit」，名字/令牌规则一变就要改两处。
  // 运行环境与调用方给的服务是**值条目**、排在最前：后面那些行在装配期注入它们时它们就在场。
  // 名字（派生名与 `@Injectable({ name })` 的别名）由装配器按令牌算，测试不拼名字。
  const configured = options.config ?? [];
  const configuredTokens = new Set(configured.map(entryProvideOf));
  const app = await bootstrapApplication({
    providers: [
      { provide: AppEnv, useValue: appEnv },
      ...(options.services ?? []),
      // 调用方给的 config 条目**原样**并进清单（`provide` 与 `config` 在 `ProviderEntry` 里就是配对的，
      // 不做 `Map` 那种「键值分离」的查表）；配过的行不再按裸条目重复出现。
      ...configured,
      ...rows.filter((entry) => !configuredTokens.has(entryProvideOf(entry))),
    ],
    ctx,
  });

  return {
    // 装配点就在这里：`sessions` 与 cordis 的 `fiber` 在**两半**装配里都成立，所以统一在这里确认一次。
    ctx: sessionAssemblyOf(ctx),
    app,
    dataDir,
    tryGet: <T>(token: TokenClass<T>): T | undefined => app.tryGet(token),
    get<T>(token: TokenClass<T>): T {
      return app.get(token);
    },
    dispose: async (): Promise<void> => {
      await app.dispose();
      if (owned) await rm(dataDir, { recursive: true, force: true });
    },
  };
}

/**
 * 按名字发布一份服务（已有就跳过，避免 "已注册" 抛错）。
 * @param ctx - cordis 上下文。
 * @param name - 上游注册名（驼峰）或我们的派生名。
 * @param value - 服务实例。
 * @returns 恒等桩（卸载由装配方负责）。
 */
export function publish(ctx: SessionTestContext, name: string, value: unknown): () => void {
  if (value === undefined) return () => undefined;
  // `reflect` 是 cordis ctx 上的普通成员（不是方法）：按记录读出它，再核两个方法在不在了。
  const store = recordView(Reflect.get(ctx, "reflect"));
  const get = store?.["get"];
  const provide = store?.["provide"];
  if (store === undefined || typeof get !== "function" || typeof provide !== "function") {
    throw new TypeError("[session-rdb test] ctx 上没有 reflect.get / reflect.provide");
  }
  if (Reflect.apply(get, store, [name, false]) !== undefined) return () => undefined;
  Reflect.apply(provide, store, [name, value]);
  return () => undefined;
}

// ---------------------------------------------------------------------------
// 本包的行清单（`mountOnto` / `mount`）：决定挂哪几行、各自的 config。
// ---------------------------------------------------------------------------

/** 挂本包的行时可以调的旋钮。 */
export interface MountOptions {
  // 落盘配置（`path: ":memory:"` 原样透传给 sqlite）。
  readonly config?: RdbConfig;
  // 数据根（`AppEnv.dataDir`）；省略时开一个临时目录，随 `dispose` 删掉。
  readonly root?: string;
  // 是否挂投影注册表：默认挂；传 `false` 时由调用方自己给替身（测"上游字段改名"那种形状）。
  readonly projections?: boolean;
  // 挂完之后往 ctx 上塞服务（源 spec 的 `ctx.provide(...)` 前置用法）。
  readonly provide?: (ctx: MountedContext) => void;
  // 建行**之前**就发布的服务（值条目）：本包的可选能力走 `inject.optional(契约令牌)`，回填注入
  // 发生在建行时，所以"要在装配期就被拿到的替身"必须走这里（`provide` 是挂完之后，喂不到注入）。
  readonly services?: readonly RowEntry[];
  // 是否挂投影检查点行：默认挂。多个实例共用一个库文件的并发写用例要关掉——它的自动写会把
  // 事件落库提前到每个 tick，跨实例抢 SQLite 写锁（那类用例量的是持久化本身，不是缓存）。
  readonly projectionCache?: boolean;
}

/** 一份本包的行装配。 */
export interface MountedRow {
  readonly ctx: MountedContext;
  readonly root: string;
  readonly persistence: SessionPersistenceRdb;
  /** 按契约令牌取本装配里的服务（新加的行不必一个个挂到本接口上）。 */
  readonly get: <T>(token: TokenClass<T>) => T;
  readonly dispose: () => Promise<void>;
  // 与 cordis 的 `ctx.plugin(...)` 同形：源 spec 拿它只调 `fiber.dispose()`。
  readonly fiber: { dispose(): Promise<void> };
}

/**
 * 把本包的行挂到一个已有的 cordis ctx 上。
 *
 * 上游的两个服务（会话存储、投影注册表）是 cordis 的 `Service`：它们要在构造里拿到 ctx 才注册自己，
 * 所以先按「已经有了就复用」的规矩建好，再作为值条目进 `mountRows` 的清单。
 * @param ctx - 已有的 cordis ctx（`createCtx()` 的产物）。
 * @param options - 落盘配置、数据根、是否挂投影注册表 / 检查点、额外的服务前置。
 * @returns ctx、数据根、落盘实现与卸载函数。
 */
export async function mountOnto(
  ctx: SessionTestContext,
  options: MountOptions = {},
): Promise<MountedRow> {
  // 会话存储：已经在这个 ctx 上装过就复用（`createCtx` 装过；`mountLoopTestDependencies`
  // 也会 `ctx.plugin(SessionStore)`）。契约派生名 `session-store` 也要发：我们的行注入的是令牌。
  // 判据是 `instanceof` **上游那个类**（`createCtx` 装的就是它）：本包的契约是另一份抽象类，
  // 上游实例不继承它——按契约判会永远为假，于是每挂一次就重复注册一次 `sessions`。
  const existing: unknown = Reflect.get(ctx, "sessions");
  const sessionStore = existing instanceof SessionStorePlugin ? existing : new SessionStorePlugin(ctx);

  // 投影注册表：调用方已经装过就只补我们的令牌派生名——我们的行注入的是令牌，不是上游驼峰名。
  const projections =
    options.projections === false
      ? undefined
      : (ctx.get("sessionProjections", false) ?? new SessionProjectionRegistry(ctx));

  const rows: RowEntry[] = [
    { provide: SessionStore, useValue: sessionStore },
    ...(projections === undefined
      ? []
      : [{ provide: SessionProjectionStore, useValue: projections }]),
    // 顺序 = 依赖：持久化最前（其余行都读它）；storage 接管紧随（它拿同一个库的句柄），
    // 检查点排在接管之后（检查点行与 KV 域落同一个库）。
    SessionPersistenceRdb,
    ...(ctx.get("storage", false) === undefined ? [] : [StorageTakeoverDefault as RowEntry]),
    ...(projections === undefined || options.projectionCache === false
      ? []
      : [SessionProjectionCacheRdb as RowEntry]),
    SessionDerivedStateRdb,
    SessionQueryRdb,
  ];

  const mounted = await mountRows(rows, {
    ...(options.root === undefined ? {} : { dataDir: options.root }),
    ctx,
    ...(options.config === undefined
      ? {}
      : { config: [{ provide: SessionPersistenceRdb, config: options.config }] }),
    ...(options.services === undefined ? {} : { services: options.services }),
  });

  const persistence = persistenceOf(mounted.tryGet(SessionPersistence));
  // `provide` 是「挂完之后往 ctx 上塞服务」：它的读者在宿主半（本包那几行已装好），所以在这里调。
  options.provide?.(mountedContextOf(mounted.ctx, mounted.app));
  return {
    // 宿主半的装配点：本包那四个服务在这一步之后才成立，所以 ctx 的类型面在这里收紧一次。
    ctx: mountedContextOf(mounted.ctx, mounted.app),
    root: mounted.dataDir ?? "",
    persistence,
    get: <T>(token: TokenClass<T>): T => mounted.get(token),
    dispose: mounted.dispose,
    fiber: { dispose: mounted.dispose },
  };
}

/**
 * 起一份独立装配（不需要在同一 ctx 上挂别的插件时用）。
 * @param options - 落盘配置、数据根、是否挂投影注册表、额外的服务前置。
 * @returns 装配结果。
 */
export async function mount(options: MountOptions = {}): Promise<MountedRow> {
  return await mountOnto(createCtx(), options);
}
