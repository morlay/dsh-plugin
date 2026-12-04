// 测试里把「ctx」交回本仓 `Context` 的那一处。
//
// `App.ctx` 声明的是 cordis 那份 `Context`，本仓的 `Context` 是它的加宽（`logger` / `get` / `provide`
// 与各域服务靠模块增强挂上来）：运行期是同一个对象，两份声明却是两条 import 路径。所以这里按形状判一次，
// 而不是把两份声明桥接一次（框架自己的 `ctxOfApp` 也是这么判的）。
import type { App, Context } from "@morlay/zephyr";

/**
 * 值是不是 cordis 的 ctx 面（`effect` / `plugin` 都是函数）。
 * @param value - 待判的值。
 * @returns 能不能当本仓 `Context` 用。
 */
function isContext(value: unknown): value is Context {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof Reflect.get(value, "effect") === "function" &&
    typeof Reflect.get(value, "plugin") === "function"
  );
}

/**
 * 取本仓的 `Context`；形状不对就抛（把「不是 ctx」与「ctx 上缺成员」分开报，别让它拖到装配中途）。
 * @param value - 待判的值。
 * @param what - 出错文案里的「这是哪一份 ctx」。
 * @returns 本仓的 `Context`。
 * @throws 值不是 cordis 的 ctx 面。
 */
export function requireContext(value: unknown, what: string): Context {
  if (!isContext(value)) throw new Error(`[spec] ${what} 不是 cordis 的 ctx 面`);
  return value;
}

/**
 * 装配根的 ctx。
 * @param app - 已起好的装配。
 * @returns 本仓的 `Context`。
 */
export function contextOf(app: App): Context {
  return requireContext(app.ctx, "装配根的 ctx");
}
