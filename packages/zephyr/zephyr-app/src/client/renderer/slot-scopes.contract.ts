// 按 scope 读 adapter / 订阅变化：**适配层**（框架层红线④的「另立独立 `@Injectable` 由适配层桥接」）。
//
// 为什么不是 `Slots` 上的方法：上游 `SlotRegistry` 的服务面上没有它们——adapter 表是 `private _scopes`
// （`registry.ts:169`），它对外的唯一读口是渲染器 host face 的 `scope()`（`ui-slots/src/renderer.ts:258`），
// 那是**渲染器内部面**，不是服务面。把 `scope()` 塞进 `Slots` 就是「契约比上游多」，dsh 形态下必崩。
//
// **台账的写入口只有一处**：`SlotsRegistry.installScope`（接管上游那一层的子类）。所以这里没有 `record`
// 那种「谁来记一笔」的口——上游行自己 `ctx.slots.installScope(...)` 装的那一笔也在台账里。
//
// ⚠️ **dsh 形态下本契约不存在**（装的是上游 `SlotRegistry`）。所以：
// - 消费方一律 `inject.optional(SlotScopes)`，{@link scopeOf} 拿不到就返回 `undefined`，**本契约永远不抛**；
// - 「拿不到 adapter 就抛」这类判断只能写在消费方（它有全部上下文）。这里**没有** `requireScope` 那种口：
//   名字承诺「抛」而实现可能是 `undefined`，比没有这个方法更难查。
import type { SlotScopeAdapter } from "@deepseek-ai/dsh-client-ui-slots/client";
import { Injectable } from "@morlay/zephyr";

/** 按作用域读 adapter / 订阅（我们这层的适配台账；dsh 形态下不存在）。 */
@Injectable()
export abstract class SlotScopes {
  /**
   * 读经我们装过的 adapter；**没有返回 `undefined`（永不抛）**。
   * @param name - 作用域名（`session` / `session-maybe` 解析同一个）。
   * @returns adapter，或 `undefined`。
   */
  abstract scopeOf(name: string): SlotScopeAdapter | undefined;

  /**
   * 订阅某个 scope 的 adapter 变化（装 / 撤 / 替换）。
   *
   * 消费方是「要响应 adapter 晚到或切换」的产品代码（右栏的在屏会话绑定），不是渲染器——
   * 渲染器那侧用上游 host face 的 `scopeRevision`（全局版本号）。
   * @param scope - 作用域名。
   * @param listener - 变化回调。
   * @returns 退订函数。
   */
  abstract onScopeChange(scope: string, listener: () => void): () => void;
}
