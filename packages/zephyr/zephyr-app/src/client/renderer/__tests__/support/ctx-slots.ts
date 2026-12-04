// 测试里读「装配根的 `ctx.slots`」的唯一口。
//
// 为什么不是 `app.get(Slots)`：`get` 给的是令牌表原值，而撤销归属靠 cordis 的 traceable 代理把 `this.ctx`
// 换成调用方（`utils.ts:170-176`）——生产路径走的是**属性读**这条。
//
// 为什么不是 `(ctx as { slots: Slots }).slots`：`ctx.slots` 的类型是上游 `SlotRegistry`（模块增强挂上来的），
// 与本包 `Slots` 契约是投影关系；判据落在「两个方法真的是函数」上，比一句断言清楚。
import type { App, Context } from "@morlay/zephyr";
import { isObjectLike, propertyOf } from "../../../shape.ts";
import type { Slots } from "../../slots.contract.ts";

/**
 * 值的形状判据：本包的 `Slots` 面（两个按名字读的口都在就是它）。
 * @param value - 反射读到的值。
 * @returns 能不能当 `Slots` 用。
 */
export function isSlots(value: unknown): value is Slots {
  return (
    isObjectLike(value) &&
    typeof Reflect.get(value, "entries") === "function" &&
    typeof Reflect.get(value, "inject") === "function"
  );
}

/**
 * 值的形状判据：本包的 `Context`（`effect` / `plugin` 都是函数就是 cordis 的 ctx 面）。
 * @param value - 待判的值。
 * @returns 能不能当本包 `Context` 用。
 */
function isContext(value: unknown): value is Context {
  return (
    isObjectLike(value) &&
    typeof Reflect.get(value, "effect") === "function" &&
    typeof Reflect.get(value, "plugin") === "function"
  );
}

/**
 * 装配根的 ctx。
 *
 * `App.ctx` 声明的是 cordis 那份 `Context`，本包的 `Context` 是它的加宽（模块增强挂上来的那些成员），
 * 运行期是同一个对象——所以这里按形状判一次，而不是把两份声明桥接一次。
 * @param app - 已起好的装配。
 * @returns 本包的 `Context`。
 * @throws 不是 cordis 的 ctx。
 */
export function ctxOfApp(app: App): Context {
  if (!isContext(app.ctx)) throw new Error("[spec] 装配根的 ctx 不是 cordis 的 ctx");
  return app.ctx;
}

/**
 * 装配根的 `ctx.slots` 属性读（traceable 代理）。
 * @param ctx - 装配根 ctx（`app.ctx` 或行 ctx）。
 * @returns `Slots` 契约面。
 * @throws ctx 上没有 `slots`（装配里没装 `provideRenderer()`）。
 */
export function slotsOfCtx(ctx: object): Slots {
  const slots = propertyOf(ctx, "slots");
  if (!isSlots(slots)) throw new Error("[spec] 装配 ctx 上没有 slots：检查 provideRenderer()");
  return slots;
}