// `slots` 的**实现行**：上游 `SlotRegistry` 的接管（`fromCordis` + `callerCtx`），本层不再自写一份。
//
// 为什么是接管而不是照抄：上游 `SlotRegistry` 本身就是完全通用的（不认识任何业务域、构造只要 `ctx`、
// 构造里 `super(ctx, 'slots')` 自己发布）。照抄一份的代价是每次上游改它我们都要跟，而「行为完全一致」
// 最便宜的兑现方式就是同一份实现。
//
// **`callerCtx: true` 是这条接管的前提**（见 `compat/from-cordis.ts` 的 `AdaptedOptions`）：
// 上游 `register()` / `installScope()` / `installLocale()` 靠 `this.ctx.effect(...)` 把撤销挂到**调用方**
// 的 fiber 上，而 `this.ctx` 之所以会变成调用方，是因为 `SlotRegistry extends Service` 带 tracker、
// `Reflect.get` 每次返回 traceable 代理（`utils.ts:170-176` 把 `this.ctx` 换成 useSite）。
// 若走 `withDeps` 代理，方法会被 `.bind(target)`，`this.ctx` 冻在行 ctx 上 → 撤销挂错 fiber、
// `registrant` 变成行名、重挂撞 boot-once。
//
// **接管的 upstream 是本文件的子类（`SlotsRegistry`），不是上游原件**：`callerCtx` 分支 `new` 出来的
// 那个实例就是被发布成 `slots` 的那一个（装配器把令牌值换成适配行的 `kFace`）。要让 `installScope`
// 多记一笔台账，覆写点只能在那个类上——对 `SlotsDefault` 覆写不会有人调到（它继承的是契约 `Slots`）。
import { SlotRegistry } from "@deepseek-ai/dsh-client-ui-renderer/client";
import type { SlotScopeAdapter } from "@deepseek-ai/dsh-client-ui-slots/client";
import { Injectable, type Context, type OnInit } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { isObjectLike, propertyOf } from "../shape.ts";
import { Slots } from "./slots.contract.ts";

/** 作用域名（上游 `installScope` 的参数类型）。 */
type SlotScopeName = Parameters<SlotRegistry["installScope"]>[0];

/** 本层要从上游 `Service` 的 `ctx` 上取的那一面：只有 `effect`。 */
interface LedgerContext {
  effect(callback: () => () => void, label: string): unknown;
}

/**
 * 值的形状判据：带 `effect` 的 ctx 面。
 * @param value - 反射读到的值。
 * @returns 是不是可用的 ctx。
 */
function isLedgerContext(value: unknown): value is LedgerContext {
  return isObjectLike(value) && typeof Reflect.get(value, "effect") === "function";
}

/**
 * 上游 `Service` 的 `protected ctx` 在我们这份 program 的类型面上读不到（`SlotRegistry` 的 d.ts 上
 * `this.ctx` 是 TS2339），所以按结构收窄一次——运行期它就在实例上（`super.installScope` 用的同一份）。
 * @param service - 接管层的实例。
 * @returns 它的 ctx。
 */
function ledgerContextOf(service: object): LedgerContext {
  const ctx = propertyOf(service, "ctx");
  if (!isLedgerContext(ctx))
    throw new TypeError(`[slots] ${service.constructor.name} 上没有可用的 ctx.effect（台账挂不上撤销）`);
  return ctx;
}

/**
 * 上游 `SlotRegistry` 的接管层：安装语义全部 `super`，只多一笔「装过哪些 scope adapter」的台账。
 *
 * 多出来的读面（{@link scopeOf} / {@link onScopeChange}）**不在 `Slots` 投影契约上**（红线④）：
 * 消费方读的是 `SlotScopes`，而 dsh 形态下这个类与那个契约都不存在。
 */
export class SlotsRegistry extends SlotRegistry {
  /** 经 {@link installScope} 装过的 adapter（`session-maybe` 与 `session` 指同一份）。 */
  private readonly adapters = new Map<string, SlotScopeAdapter>();

  private readonly listeners = new Map<string, Set<() => void>>();

  /**
   * 装 adapter，并记一笔台账（装、撤各一次，撤时通知）。
   *
   * 撤销**仍归调用方 fiber**：经 traceable 代理调进来时 `this.ctx` 已是装它的那一行的 ctx，`super`
   * 收到同一个 `this`，所以两笔 `ctx.effect` 落在同一个 fiber 上。
   * @param scope - 作用域名。
   * @param adapter - 该作用域绑定的适配面。
   */
  override installScope(scope: SlotScopeName, adapter: SlotScopeAdapter): void {
    super.installScope(scope, adapter);
    ledgerContextOf(this).effect(
      () => {
        this.adapters.set(scope, adapter);
        this.notify(scope);
        return () => {
          if (this.adapters.get(scope) !== adapter) return;
          this.adapters.delete(scope);
          this.notify(scope);
        };
      },
      `slots.installScope(${JSON.stringify(scope)}): 台账`,
    );
  }

  /**
   * 读装过的 adapter（`session-maybe` 与 `session` 解析同一个）。
   * @param name - 作用域名。
   * @returns adapter，或 `undefined`。
   */
  scopeOf(name: string): SlotScopeAdapter | undefined {
    return this.adapters.get(normalizeScope(name));
  }

  /**
   * 订阅某个作用域的 adapter 变化（装 / 撤 / 替换）。
   * @param scope - 作用域名。
   * @param listener - 变化回调。
   * @returns 退订函数。
   */
  onScopeChange(scope: string, listener: () => void): () => void {
    const name = normalizeScope(scope);
    const set = this.listeners.get(name) ?? new Set<() => void>();
    set.add(listener);
    this.listeners.set(name, set);
    return () => {
      set.delete(listener);
    };
  }

  private notify(scope: string): void {
    for (const listener of Array.from(this.listeners.get(normalizeScope(scope)) ?? [])) listener();
  }
}

/**
 * `session-maybe` 与 `session` 指同一个 adapter（上游约定）。
 * @param name - 作用域名。
 * @returns 归一后的作用域名。
 */
function normalizeScope(name: string): string {
  return name === "session-maybe" ? "session" : name;
}

/** `slots` 的实现：上游 `SlotRegistry` 的接管（`SlotsRegistry`），经 `callerCtx` 保留调用方撤销语义。 */
@Injectable()
export class SlotsDefault
  extends fromCordis(Slots, SlotsRegistry, { callerCtx: true })
  implements OnInit
{
  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx);
  }
}