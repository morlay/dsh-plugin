// `@Command()`：命令贡献的登记写法（`@Command()` + `implements CommandContribution`，不手写 `register`）。
//
// **每类一个具体装饰器**：这里只做「命令」这一类的登记，不参数化注册表、不留通用入口——
// `@Tool` / `@Skill` / `@Policy` 三个装饰器**各自一份**：形态真的完全一致时才谈提取（提取前先记 ADR）。
//
// 手法与 `configure` 相同：装饰器返回**子类**。`inject()` 是构造期的字段占位，zephyr 只解析
// 实例**自有**字段，所以要拿到注册表就得自己构造实例；登记发生在装配期（provider 的 `onInit`），
// 撤销随行卸载（`onDispose`）。
import { inject, Injectable, type Context } from "@morlay/zephyr";
import { CommandRegistry } from "./command-registry.contract.ts";
import type { CommandContribution } from "./command-contribution.ts";

/**
 * 贡献类的构造面。
 *
 * 用 `any[]` 而不是 zephyr 的 `Newable`（`never[]`）：TS 的混入规则（TS2545）要求被 `extends` 的
 * 类型变量的构造是「单个 `any[]` rest 参数」，写成 `never[]` 或 `ConstructorParameters<T>` 都不认。
 */
// oxlint-disable-next-line typescript/no-explicit-any -- mixin 的构造签名必须是 `any[]`（TS2545），`never[]` 不被 `extends` 接受
type CommandClass<T> = new (...args: any[]) => T;

/** 贡献类自己写的生命周期（装饰器只包一层：有没有、是不是函数都在运行期判）。 */
interface ContributionHooks {
  readonly onInit?: (ctx: Context) => unknown;
  readonly onDispose?: () => unknown;
}

/**
 * 读贡献类原型上的两个生命周期钩子。
 * @param prototype - 贡献类的原型（混入签名的 `any`，逐字段判）。
 * @returns 存在的钩子（没有就是 `undefined`，调用点用 `?.call` 保住 `this`）。
 */
function contributionHooksOf(prototype: unknown): ContributionHooks {
  const proto: object = Object(prototype);
  const onInit: unknown = Reflect.get(proto, "onInit");
  const onDispose: unknown = Reflect.get(proto, "onDispose");
  // 交出去的是**原型上的原函数**：调用点用 `?.call(this, …)` 保住实例 `this`（贡献方读自己的注入字段）。
  return {
    ...(isCallable(onInit) ? { onInit } : {}),
    ...(isCallable(onDispose) ? { onDispose } : {}),
  };
}

/**
 * 判一个原型成员可调用（`typeof === "function"` 的收窄：`Function` 交不出调用签名）。
 * @param value - 原型上的成员。
 * @returns 是不是可调用。
 */
function isCallable(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === "function";
}

/**
 * 把类声明成一条命令贡献：装配期登记进 `CommandRegistry`，行卸载时撤销。
 *
 * ```ts
 * @Command()
 * export class GoalCommand implements CommandContribution { … }   // 包仍有自己的 module.ts
 * ```
 * @returns 类装饰器（返回绑好装配期登记的 Provider 子类）。
 */
export function Command(): <T extends CommandClass<CommandContribution>>(target: T) => T {
  return <T extends CommandClass<CommandContribution>>(target: T): T => {
    // 贡献方自己写的生命周期：装饰器只**包一层**，不能把它吞掉。原型上有没有、是不是函数
    // 都按运行期判（`target.prototype` 是混入签名的 `any`，不在这里断言它的形状）。
    const hooks = contributionHooksOf(target.prototype);

    // 不写构造：`CommandClass<T>` 的构造签名已经是「单个 `any[]` rest 参数」，`extends` 直接通过；
    // 再手写一个只转发的构造是冗余的（也会让 `no-useless-constructor` 报红）。
    class CommandProvider extends target {
      /** 注册表：构造期占位，装配期解析（`inject` 只在 Provider 自有的字段生效）。 */
      private readonly registry = inject(CommandRegistry);

      /** 这一条的撤销函数：`onDispose` 里调一次，行卸载即从注册表里摘掉。 */
      private release: (() => void) | undefined;

      async onInit(ctx: Context): Promise<void> {
        await hooks.onInit?.call(this, ctx);
        this.release = this.registry.register({
          name: this.name,
          description: this.description,
          // 上游把贡献冻结成副本再调 `handler`：包一层把 `this` 留在实例上（否则 handler 的
          // `this` 是那份副本，注入的依赖全都读不到）。
          handler: (invocation) => this.handler(invocation),
        });
      }

      async onDispose(): Promise<void> {
        this.release?.();
        this.release = undefined;
        await hooks.onDispose?.call(this);
      }
    }

    // 令牌名沿用贡献类自己：`Injectable` 按类名取服务名，叫 `CommandProvider` 的话每条命令
    // 都会挤到同一个名字上。
    Object.defineProperty(CommandProvider, "name", { value: target.name });
    Injectable()(CommandProvider);
    // 子类实例就是 `T` 的实例（它 `extends target`）；TS 不认「类型变量的 `extends` 结果仍是 `T`」，
    // 这里是唯一的断言，且是就地收窄——不是先抹成 `unknown` 再转。
    return CommandProvider;
  };
}
