// `session` / `session-maybe` 的 scope adapter：layout 的 main/sidebar 子树会渲染这个 scope，
// 缺了它渲染直接抛 `SlotAssemblyError`。真正有会话数据的那行（上游 `ui-session`）不在本链里，
// 这里装的是**空投影**：`session-maybe` 语义就是「可能没有会话」，空投影正是它的合法形态。
import type {
  RootStandardSourceContribution,
  SlotScopeAdapter,
  StandardSourceBinding,
} from "@deepseek-ai/dsh-client-ui-slots";
import { inject, type Context } from "@morlay/zephyr";
import { Slot, SlotContribution, SlotScopes } from "@morlay/zephyr-app/client";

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
 * 有真实实现时（`SlotScopes.scopeOf('session')` 已给出 adapter）它**不装**，避免重装冲突。
 */
@Slot({
  scope: { session: absentSessionAdapter() },
  root: absentSessions,
})
export class SessionScopeContribution extends SlotContribution {
  /**
   * 已经装过的 scope adapter（我们这条路的台账）。**读的是 `SlotScopes`，不是 `Slots.spec`**：
   * `spec` 查的是**位置声明**（slot 的 kind/scope），没有叫 `session` 的位置，那里永远 `undefined`。
   *
   * 自己 inject 而不是用基类的 `this.slotScopes`：那个字段在 `super.onInit(ctx)` 里才就位，
   * 而这里要判断的正是「要不要调 `super.onInit`」。
   */
  private readonly scopes = inject.optional(SlotScopes);

  // `SlotScopes` 的台账只记「经我们这条路装的」。上游行自己装的 `session` adapter 这里看不到 ——
  // 所以本行的兜底只在「本链里没有 `ui-session` 行」这个前提下成立（见文件头注）。
  override onInit(ctx: Context): void {
    if (this.scopes?.scopeOf("session") !== undefined) return;
    super.onInit(ctx);
  }
}
