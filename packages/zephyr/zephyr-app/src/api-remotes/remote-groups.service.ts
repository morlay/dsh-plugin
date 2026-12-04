// **remote 组的唯一消费入口**：读全部 `@RemoteGroup` 声明，逐个注册执行面与 API 面。
//
// 一个 `@RemoteGroup` 类就是这一组 remote 的**全部声明**（组名、方法、descriptor 来源）。
// 声明在各种的契约上，消费只在这里——各域的 `onInit` 不再调 `registerRemoteGroup`，`provide` 里也不再
// 写 `remoteDescriptor(...)`（那第二处是手抄：组名只存在于装饰器上，那条 descriptor 不知道自己属于哪一组）。
//
// **实例从哪来（设计「未决 1」的结论：A 路）**：不走多值令牌。
// zephyr 的多值表**只**来自装配清单条目（`bootstrap.ts` 把 `meta.multi` 的条目实例 push 进 multi 表），
// 而 `@RemoteGroup` 的宿主实现类 `extends` 契约、走的是「复用契约 meta」那条分支
// （`token.ts` 的 `Injectable`：继承契约且没写 `multi` ⇒ 同一个令牌，不另立身份）。
// 所以「装饰器里 provide 一次」在现有装配器上不成立；给它加「按标记自动追加多值条目」的能力则是改运行时语义
// （框架层红线②）。这里走 A：`@RemoteGroup` 在**类自身上**打一个标记（`kRemoteGroupHost`），本行遍历
// 已装配的服务面把它们挑出来——与上游 gateway 的 `collectSrcClaims` 同一个读法（`ctx.reflect.store`）。
//
// **为什么读 `store` 而不是 `ctx.get(...)`**：`ctx.get` 会把服务包成 traceable 代理，而标记在**类**上；
// `store` 里的 `value` 是原始实例，构造面直接就是那个被装饰的类。
//
// **这一行在装配里排在谁之后**：`RemoteHandlers` / `Remote` 都声明成 optional 注入，而 optional 也参与
// 依赖边（`bootstrap.ts` 的 `requiredTokensOf`），所以本行一定在两端各自的实现之后激活；待注册的实例本身
// 在第一阶段（构造 + `provide`）就已在 `store` 里，不受清单先后影响。
import {
  inject,
  Injectable,
  rootContextKey,
  type Context,
  type OnDispose,
  type OnInit,
} from "@morlay/zephyr";
import { isObjectLike, isRecord, propertyOf } from "@morlay/zephyr-app/contract";
import { RemoteHandlers } from "../api-gateway/remote-handlers.contract.ts";
import {
  isRemoteGroupHost,
  remoteGroupBindingOf,
  remoteGroupNameOf,
  type RemoteGroupContribution,
} from "../contract/remote-decorators.ts";
import { registerRemoteGroup } from "../remote/register.ts";
import { Remote } from "../remote/remote.contract.ts";

/**
 * 一份绑定是不是 `$mount` 能吃的（有一张 `descriptors` 表）。
 * @param value - 声明里的 `TypertRemote`，或 `loadTypertRemote()` 的返回值（已剥 `default`）。
 * @returns 是不是绑定。
 */
function isContribution(value: unknown): value is RemoteGroupContribution {
  return isRecord(value) && Array.isArray(value["descriptors"]);
}

/**
 * 一份绑定 → `$mount` 的入参。
 *
 * 惰性通道给回来的可能是**模块**（`() => import("@deepseek-ai/<pkg>/remote")` 的原样产物）：
 * `default` 那一层在这里剥：`() => import("…/remote")` 的原样产物是模块，`$mount` 吃的是它的导出。
 * @param contribution - 声明里 `TypertRemote` 的原值，或 `loadTypertRemote()` 的返回值。
 * @returns `$mount` 的入参（未收窄，由 {@link isContribution} 判）。
 */
function mountedFormOf(contribution: unknown): unknown {
  return propertyOf(contribution, "default") ?? contribution;
}

/**
 * 已装配的服务面里，`@RemoteGroup` 的宿主实例（按 `store` 的登记顺序）。
 *
 * 只认**类自己**标了 `@RemoteGroup` 的：`@RemoteClient()` 的消费形态 `extends` 契约、会继承契约上的标记，
 * 它不是宿主（见 `isRemoteGroupHost`）。
 * @param ctx - 本行的 ctx（读它的根）。
 * @returns 宿主实例（去重）。
 */
function hostInstancesOf(ctx: Context): object[] {
  const reflect = propertyOf(ctx[rootContextKey], "reflect");
  const store = propertyOf(reflect, "store");
  // `ReflectService.store` 是 symbol-keyed（`Object.values` 只枚举字符串键，永远拿不到东西）。
  if (!isRecord(store)) return [];
  const found: object[] = [];
  for (const key of Reflect.ownKeys(store)) {
    const value = propertyOf(Reflect.get(store, key), "value");
    if (!isObjectLike(value) || found.includes(value)) continue;
    if (!isRemoteGroupHost(propertyOf(value, "constructor"))) continue;
    found.push(value);
  }
  return found;
}

/**
 * remote 组的装载入口（设计里的 `@Injectable({ name: "remoteGroups" })`）。
 *
 * 两端各自只做自己那一半：宿主装配里有 `RemoteHandlers`（执行面）、客户端装配里有 `Remote`（API 面）。
 * 两个都是 optional，同一行因此能在两个装配里都用——缺哪一半就只做另一半。
 */
@Injectable()
export class RemoteGroupsDefault implements OnInit, OnDispose {
  /** 宿主半的执行面（`<组>/<方法>` 可调）。客户端装配里没有它。 */
  private readonly handlers = inject.optional(RemoteHandlers);

  /** 客户端半的 API 面（`remote.<组>` 可读）。宿主装配里没有它。 */
  private readonly remote = inject.optional(Remote);

  /** 这次装载登记下的撤销函数（卸载时逆序跑）。 */
  private readonly disposers: Array<() => Promise<void> | void> = [];

  /**
   * 逐个宿主实例注册：执行面（`registerRemoteGroup`）与 API 面（`Remote.$mount`）各按自己那一半来。
   * @param ctx - 本行的 ctx（`hostInstancesOf` 读它的根）。
   * @throws 声明了 `TypertRemote`，但它不是 `$mount` 能吃的形状。
   */
  async onInit(ctx: Context): Promise<void> {
    const handlers = this.handlers;
    const remote = this.remote;
    // 两面都没有：这份装配不消费 remote 组（精简栈）。不做事，也不报错——那是装配方的事实。
    if (handlers === undefined && remote === undefined) return;
    for (const instance of hostInstancesOf(ctx)) {
      if (handlers !== undefined) this.disposers.push(registerRemoteGroup(handlers, instance));
      if (remote === undefined) continue;
      const binding = remoteGroupBindingOf(propertyOf(instance, "constructor"));
      // 没声明绑定：这一组只做执行面（API 面由该域自己的行负责，或它本来就没有上游工作面）。
      if (binding === undefined) continue;
      // 两个都给时**以 `TypertRemote` 为准**：静态引用是显性的那一份，惰性通道只在没给静态时才走。
      const loaded =
        binding.TypertRemote ??
        (binding.loadTypertRemote === undefined ? undefined : await binding.loadTypertRemote());
      if (loaded === undefined) continue;
      const contribution = mountedFormOf(loaded);
      if (!isContribution(contribution)) {
        throw new Error(
          `[remote] ${remoteGroupNameOf(instance.constructor) ?? "(无组名)"} 的 TypertRemote 不是 ` +
            "`{ descriptors: [...] }` 形状：$mount 只能挂这一种（检查 @RemoteGroup 的 TypertRemote / loadTypertRemote）",
        );
      }
      this.disposers.push(await remote.$mount(contribution));
    }
  }

  async onDispose(): Promise<void> {
    for (const dispose of [...this.disposers].toReversed()) await dispose();
    this.disposers.length = 0;
  }
}
