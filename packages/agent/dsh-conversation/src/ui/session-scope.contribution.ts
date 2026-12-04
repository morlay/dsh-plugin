// `session` / `session-maybe` 的 scope adapter：layout 的 main/sidebar 子树会渲染这个 scope，
// 缺了它渲染直接抛 `SlotAssemblyError`。
//
// 真 adapter 由**上游 `ui-session` 行**装（`client/index.ts:633` 的 `ctx.slots.installScope("session", …)`），
// 它在本仓的那一行是 `session-layout.ts`（`provideSessionShell()`）。本文件是**兜底**：
// 该行不在的装配里给一份空投影——`session-maybe` 的语义就是「可能没有会话」，空投影正是它的合法形态。
//
// 判据（`__tests__/session-scope-fallback.spec.ts` 四条）：真 adapter 在就不装；不在才装；
// **行序两种都成立**（不靠清单顺序碰巧对）；台账漏记时 fail loud（不静默占掉这个 scope）。
// 承载者是 `@morlay/zephyr-app`（渲染器与 slot 机制在它那儿），这里从它的契约出口取。
import type {
  RootStandardSourceContribution,
  SlotScopeAdapter,
  StandardSourceBinding,
} from "@morlay/zephyr-app/contract";
import { inject, type Context } from "@morlay/zephyr";
import { Slot, SlotContribution, SlotScopes } from "@morlay/zephyr-app/client";
import { UiSession } from "@morlay/dsh-conversation/contract";

/** 无会话：标准源全空，绑定不带 scope key。 */
export function absentSessionAdapter(): SlotScopeAdapter {
  const binding: StandardSourceBinding = { key: undefined, hooks: {}, keyedHooks: {}, props: {} };
  const source = { getSnapshot: () => binding, subscribe: () => () => {} };
  return { current: source, bindingSource: () => source };
}

/** layout / sidebar 的组件读这两个 root 标准 seat（`useSessions` / `useSessionStatus`）。 */
export const absentSessions: RootStandardSourceContribution = {
  hooks: {
    sessions: { getSnapshot: () => ({ byId: {}, allIds: [] }), subscribe: () => () => {} },
    sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} },
  },
};

/**
 * 兜底：没有 `ui-session` 行时提供 `session` scope 与 root 标准源，让渲染前提成立。
 *
 * **正确性不依赖清单行序**：下面那个 `uiSession` 字段就是排序边——装配器按注入占位做依赖序
 * （`bootstrap.ts` 的 `requiredTokensOf`），所以本行总在 `ui-session` 行**之后**激活，读台账时
 * 真 adapter 已经装好了。装的是空投影还是让位，由台账那一刻的事实决定，不由谁的清单在前。
 */
@Slot({
  scope: { session: absentSessionAdapter() },
  root: absentSessions,
})
export class SessionScopeContribution extends SlotContribution {
  /**
   * 已装过的 scope adapter（`SlotScopes` 台账）。**读台账，不读 `Slots.spec`**：
   * `spec` 查的是**位置声明**（slot 的 kind/scope），没有叫 `session` 的位置，那里永远 `undefined`。
   *
   * 自己 inject 而不是用基类的字段：那一个在 `super.onInit(ctx)` 里才就位，而这里要判断的正是
   * 「要不要调 `super.onInit`」。
   */
  private readonly scopes = inject.optional(SlotScopes);

  /**
   * `ui-session` 行的令牌：**只当排序边用**（值在 `onInit` 的第三条判据里读）。
   *
   * 为什么不能省：`ui-session` 与兜底装的是**同一个 scope**（上游 `installScope` 撞车直接抛
   * `slot scope 'session' already has an adapter`）。兜底先跑就会占掉它，真 adapter 随后装不上——
   * 而那正是「右栏空白八轮」的那条链。靠清单顺序躲是脆的（`rightbar-seats.spec.dom.tsx` 就是
   * 用两种行序钉这件事的），所以把「我在你之后」写成注入边，由装配器排序。
   */
  private readonly uiSession = inject.optional(UiSession);

  override onInit(ctx: Context): void {
    // 台账不在 = 装的是上游 `SlotRegistry`（dsh 形态），或这一半压根没装渲染面。两种情况下
    // `session` scope 由上游行自己管，本行不介入：硬装会撞它的 adapter。
    if (this.scopes === undefined) return;
    // 真 adapter 已装（排序边保证真行先跑）：让位，不重复装。
    if (this.scopes.scopeOf("session") !== undefined) return;
    // 真行在、台账却没有它——那是台账漏记（95dc967f 修的就是这笔丢失）。此时装空投影会把真 adapter
    // 顶掉，症状是「有会话、右栏却恒空」。停在这里，把排查点指到台账那一笔。
    if (this.uiSession !== undefined)
      throw new Error(
        "session scope 兜底：ui-session 行在装配里，但它的 adapter 没进 SlotScopes 台账；" +
          "此时装空投影会占掉这个 scope（上游 installScope 随后撞 already has an adapter）。" +
          "查 SlotsRegistry.installScope 里记台账的那一笔。",
      );
    super.onInit(ctx);
  }
}