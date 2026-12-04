// `@Slot({...})`：一行往 slot 里贡献什么，写在**声明处**，装配时自动应用。
//
// 它同时是 `@Injectable()`：声明了 slot 贡献的类就是一行 provider，不需要再叠一个装饰器。
// 应用逻辑由装饰器接管（包在 `onInit` 外层），调用方不再手写 `applySlotDeclaration`。
import {
  Injectable,
  inject,
  Logger,
  type Context,
  type OnDispose,
  type OnInit,
} from "@morlay/zephyr";
import { isRecord, propertyOf } from "../shape.ts";
import {
  registerAtRuntime,
  registerFactoryAtRuntime,
  type RuntimeSlotEntry,
} from "./slot-registration.ts";
import { SlotLedger } from "./slot-ledger.contract.ts";
import { Slots, type SlotsSurface } from "./slots.contract.ts";

/**
 * `@Slot` 的 options：**只放与注入无关的静态贡献**（值本身在声明期就确定）。
 *
 * 需要 `inject()` 的贡献写成类方法（与 `@SlotView.render()` 同一口径）：
 * `slotRoot()` / `slotScope()` / `slotLocale()` / `slotRegistrations()` / `slotFactories()`。
 */
export interface SlotDeclaration {
  /** 装 locale 面（`installLocale`，`ui-locale` 行）。 */
  readonly locale?: Parameters<Slots["installLocale"]>[0];
  /** 装 scope adapter（`installScope`，如 `ui-session` 的 `session`）。 */
  readonly scope?: Readonly<Record<string, Parameters<Slots["installScope"]>[1]>>;
  /** 贡献 root 标准源（`provideRoot`，可多条）。**不含注入**：要读注入的写 `slotRoot()` 方法。 */
  readonly root?:
    | Parameters<Slots["provideRoot"]>[0]
    | readonly Parameters<Slots["provideRoot"]>[0][];
  /** 注册组件（`register` / `inject` + `register`）。 */
  readonly register?: readonly SlotRegistration[];
  /** 注册组件工厂（`registerFactory` / `inject` + `registerFactory`）。 */
  readonly registerFactory?: readonly SlotFactoryRegistration[];
}

/** 需要注入的贡献：写在类方法里（`this` 上已有注入的依赖）。 */
export interface SlotContributionMethods {
  /** root 标准源（可多条）。 */
  slotRoot?(): Parameters<Slots["provideRoot"]>[0] | readonly Parameters<Slots["provideRoot"]>[0][];
  /** scope adapter（`session` 等）。 */
  slotScope?(): Readonly<Record<string, Parameters<Slots["installScope"]>[1]>>;
  /** locale 面。 */
  slotLocale?(): Parameters<Slots["installLocale"]>[0];
  /** 组件注册。 */
  slotRegistrations?(): readonly SlotRegistration[];
  /** 工厂注册。 */
  slotFactories?(): readonly SlotFactoryRegistration[];
}

/** 一次组件注册：目标 slot + options + 组件。 */
export interface SlotRegistration {
  /** 目标 slot 名（`"root"`、`"sidebar.left"`…）：用 `inject` 的 key 类型（那是全集）。 */
  readonly at: Parameters<Slots["inject"]>[0];
  /**
   * 注册选项（`register` 的**擦除面**去掉 `name`——`at` 会覆盖进去）。
   *
   * 为什么不用 `Parameters<Slots["register"]>[0]`：那是「按 key 推断」的那条重载，`kind` 相关的字段
   * （`id` / `key` / `select`）只在对应 kind 的键上才存在——而这里的 `at` 是运行期才知道的名字，
   * 静态上根本没有那个 key。声明处写 `id` 是正常的（`kind: "list"` 的位置都要它），所以类型取擦除面。
   */
  readonly options?: Omit<RuntimeSlotEntry, "name">;
  /** 组件。 */
  readonly component: Parameters<Slots["register"]>[1];
  /**
   * 等目标 slot 被声明后再注册（上游 `slots.inject(name, () => register(...))` 的语义）。
   * 目标 slot 由别的行声明时必须开；`root` 是内建的，不需要。
   */
  readonly inject?: boolean;
}

/** 一次工厂注册。 */
export interface SlotFactoryRegistration {
  readonly at: Parameters<Slots["inject"]>[0];
  readonly options?: Omit<Parameters<Slots["registerFactory"]>[0], "name">;
  readonly factory: Parameters<Slots["registerFactory"]>[1];
  readonly inject?: boolean;
}

const kSlotDeclaration = Symbol.for("zephyr.slot-declaration");

/**
 * `@Slot` 声明的形状判据。
 *
 * 声明是本模块写上去的，但读它的时候只拿到 `unknown`（symbol 键 + 反射）：查一遍比断言一句强，
 * 而且这里查的正是下面真会读的那几个字段。
 * @param value - 反射读到的值。
 * @returns 是不是一份 `@Slot` 声明。
 */
function isSlotDeclaration(value: unknown): value is SlotDeclaration {
  if (!isRecord(value)) return false;
  const scope = value["scope"];
  if (scope !== undefined && !isRecord(scope)) return false;
  const register = value["register"];
  if (register !== undefined && !Array.isArray(register)) return false;
  const factories = value["registerFactory"];
  return factories === undefined || Array.isArray(factories);
}

/**
 * 读一行的声明（没声明过就是 `undefined`）。
 * @param instance - 贡献行的实例。
 * @returns 声明，或 `undefined`。
 */
export function slotDeclarationOf(instance: object): SlotDeclaration | undefined {
  const found = propertyOf(propertyOf(instance, "constructor"), kSlotDeclaration);
  return isSlotDeclaration(found) ? found : undefined;
}

/**
 * 应用一条声明。顺序固定：先装 scope（渲染要在它之后），再贡献 root，最后 register。
 * @param slots - 本链的 `Slots` 面（上游投影：只用上游也有的成员）。
 * @param declaration - 从类上读到的声明。
 * @param owner - 声明所属的实例（函数式 `root` 会拿到它）。
 * @param ledger - 我们的位置台账（同上：dsh 形态下不存在）。经本函数注册的 key 记进它。
 * @param logger - 诊断出口（`inject` 的「位置从没声明」用它；上游不告警，见那段注释）。
 * @returns 逆序撤销（与安装顺序相反）。
 */
export function applySlotDeclaration(
  slots: SlotsSurface,
  declaration: SlotDeclaration,
  owner?: SlotContributionMethods,
  ledger?: SlotLedger,
  logger?: { warn(message: string): void },
): () => void {
  const undo: (() => void)[] = [];

  // 两类来源合在一起：options 里的**静态**声明 + 类方法里的**带注入**声明。
  const scopes = { ...declaration.scope, ...owner?.slotScope?.() };
  const locales = [declaration.locale, owner?.slotLocale?.()].filter(
    (item): item is Parameters<Slots["installLocale"]>[0] => item !== undefined,
  );
  const fromOptions =
    declaration.root === undefined
      ? []
      : Array.isArray(declaration.root)
        ? declaration.root
        : [declaration.root];
  const fromMethod = owner?.slotRoot?.();
  const roots = [
    ...fromOptions,
    ...(fromMethod === undefined ? [] : Array.isArray(fromMethod) ? fromMethod : [fromMethod]),
  ];
  const registrations = [...(declaration.register ?? []), ...(owner?.slotRegistrations?.() ?? [])];
  const factories = [...(declaration.registerFactory ?? []), ...(owner?.slotFactories?.() ?? [])];

  // 顺序固定：locale → scope → root → register → registerFactory（撤销逆序）。
  //
  // `installLocale` / `installScope` **没有返回值**（上游语义，`registry.ts:320,361`）：撤销由 cordis
  // 挂在**调用方的 fiber** 上，本行卸载时自动带走，所以这里不 push 任何 undo（以前 push `undefined`
  // 会在 `onDispose` 里抛 `TypeError: dispose is not a function`）。
  // **必须用传进来的 `slots`（调用方在它自己的 `ctx.slots` 属性读上拿到的代理）**：撤销归属靠 cordis 的
  // traceable 代理把 `this.ctx` 换成调用方（`utils.ts:170-176`）。实测：走代理能重装、走 `inject(Slots)`
  // 的原值时撞 boot-once。账那一笔由接管层的 `installScope` 自己记，这里不另记。
  for (const face of locales) slots.installLocale(face);
  // 作用域名是**安装方**定义的自由字符串（`session` / `probe`…）：契约上就是 `string`，不需要收窄。
  for (const [scope, adapter] of Object.entries(scopes)) slots.installScope(scope, adapter);
  for (const contribution of roots) undo.push(slots.provideRoot(contribution));
  for (const item of registrations) {
    // 没有 `registerDynamic`（上游没有这个词）：key 只有运行时才知道，走运行期注册的适配面
    // （`slot-registration.ts`，那里把上游的擦除签名与形状校验写清）。
    const options = { ...item.options, name: item.at };
    ledger?.seen(item.at);
    if (item.inject !== true) {
      undo.push(registerAtRuntime(slots, options, item.component));
      continue;
    }
    // `inject` 等位置声明：上游**不告警**（`registry.ts:233-295` 没有 logger 调用），于是「等了一辈子没等到」
    // 表现为功能静默缺失（侧栏少一半、面板不出现）。这条诊断在本仓反复救过场，所以由 L2 补：
    // 用上游面的 `spec` 判一次，判据是**本行卸载时仍没声明**——晚声明（依赖先挂、声明后到）不该告警。
    const injectUndo = slots.inject(item.at, () =>
      registerAtRuntime(slots, options, item.component),
    );
    undo.push(() => {
      injectUndo();
      if (slots.spec(item.at) !== undefined) return;
      logger?.warn(
        `[slots] 位置 "${item.at}" 从未被声明：等它的注册没有发生（检查父行 register 的 children 里有没有这一条）`,
      );
    });
  }
  for (const item of factories) {
    const options = { ...item.options, name: item.at };
    undo.push(
      item.inject === true
        ? slots.inject(item.at, () => registerFactoryAtRuntime(slots, options, item.factory))
        : registerFactoryAtRuntime(slots, options, item.factory),
    );
  }
  return () => {
    for (const dispose of [...undo].toReversed()) dispose();
  };
}

/**
 * 贡献行的**基类**：`onInit` 里读自己类上的 `@Slot` 声明并应用，`onDispose` 里把它撤掉。
 *
 * 不用「装饰器包 `onInit`」那种写法：包装会返回一个新类，字段初始化与 `this` 身份都变得不直观。
 * 继承则相反——子类的字段先初始化，`onInit` 在构造完成之后跑，`this` 就是子类实例。
 *
 * **登记即回滚**：一行会被**卸载后重挂**（`bootstrapApplication` 每行一个 fiber，per-agent 装配与
 * 开发期换树都走同一条路）。行自己 provide 的服务随 fiber 消失，但**注册进别人注册表的东西不会**——
 * 所以往别人的注册表里写的每一笔都必须经 {@link own} 记下来，卸载时撤销。
 */
export abstract class SlotContribution implements OnInit, OnDispose {
  /**
   * 本行的槽注册表面。
   *
   * **必须从自己的 `ctx` 属性读**，不能用 `inject(Slots)`：`inject` 给的是装配器令牌表里的**原值**，
   * 而上游 `SlotRegistry` 的 `installScope` / `installLocale` 依赖 cordis 的 traceable 代理把
   * `this.ctx` 换成**调用方**（`utils.ts:170-176`）——只有 `ctx.slots` 这条属性读会返回代理，
   * 撤销才会挂到本行 fiber 上。实测（两条路径各起一份 app）：
   *
   * ```
   * ctx 属性读       → 行 fiber dispose 后能重装 locale（撤销挂对了）
   * inject(Slots)    → 撞 "locale face already installed"（撤销没挂到行 fiber）
   * ```
   *
   * 副作用：它在 `onInit` 里才就位，所以子类**不要在构造期/字段初始化里用它**。
   */
  protected slots!: SlotsSurface;

  /** 位置台账（**可选**：dsh 形态下不存在）。经本行注册的位置 key 记一笔。 */
  protected readonly slotLedger = inject.optional(SlotLedger);

  /** 诊断出口：`inject` 等的位置从没声明时留痕（上游不告警，见 `applySlotDeclaration` 的注释）。 */
  private readonly rowLogger = inject(Logger);

  /** 本行往**别人的注册表**里写下的那些登记的撤销函数（`onDispose` 时逆序跑）。 */
  private readonly disposers: (() => void)[] = [];

  /**
   * 把往**别人的注册表**里写下的一笔记下来：本行卸载时撤销它。
   *
   * 顺序是**逆序**（后登记的先撤，与安装顺序相反）。同一个 disposer 传两次**不去重**——调用方自己
   * 负责（去重要记身份，而这一层看不见别人注册表的条目）。
   * @param disposer - 那条登记自己的撤销函数（一般就是注册表 `register` 的返回值）。
   */
  protected own(disposer: () => void): void {
    this.disposers.push(disposer);
  }

  onInit(ctx: Context): void {
    // 从**本行 ctx 的属性读**拿代理（见 `slots` 字段的注释）：撤销归属全靠这一步。
    this.slots = ctx.slots;
    const declaration = slotDeclarationOf(this);
    if (declaration === undefined) return;
    // 声明的撤销也经 own 记账：它排在贡献方法（`slotRoot()` 等）的 own 之后，逆序时最先跑。
    this.own(
      applySlotDeclaration(
        this.slots,
        declaration,
        contributionFaceOf(this),
        this.slotLedger,
        this.rowLogger,
      ),
    );
  }

  /**
   * 收尾：逆序跑本行 own 住的所有撤销。
   *
   * **子类 override 它必须 `super.onDispose()`**：否则本行往别人注册表里写的那些静默留着，
   * 下一次重挂就撞 `already registered`（正是这条接缝要防的那种"活过自己 fiber"）。
   */
  onDispose(): void {
    // 取走再跑：`splice(0)` 同时保证重复调用不再跑第二遍（幂等）。
    for (const dispose of this.disposers.splice(0).toReversed()) dispose();
  }
}

/**
 * 把一行的实例当**贡献面**用（带注入的贡献方法写在子类上，五个全是可选项）。
 *
 * `SlotContributionMethods` 的成员全可选，所以「实例 → 这个面」是收窄一次的单断言：
 * 应用侧因此不必到处按成员存在与否断言实例的形状。
 * @param instance - 贡献行的实例。
 * @returns 贡献面（一项都没实现也合法）。
 */
export function contributionFaceOf(instance: object): SlotContributionMethods {
  return instance;
}

/**
 * 声明这一行往 slot 里贡献什么；同时把它注册成 provider（`@Injectable()` 的语义）。
 *
 * 用法：`class X extends SlotContribution` + `@Slot({...})`。带注入的贡献写成类方法
 * （`slotRoot()` 等），options 里只放静态值。
 */
export function Slot(declaration: SlotDeclaration): ClassDecorator {
  return (target) => {
    Object.defineProperty(target, kSlotDeclaration, { value: declaration, configurable: true });
    // 无条件打：`Injectable()` 在原型链已有元数据时沿用继承来的令牌（`token.ts` 的 `inherited` 分支），
    // 不会按本类名重推——这条由 `dependency-token-normalize.spec.ts` 钉住。
    Injectable()(target);
  };
}