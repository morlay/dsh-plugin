// **最小装配**用的通用 absent scope（`session`）。
//
// 为什么在 `testing/` 而不是 L1：上游 `SlotRegistry` 没有「兜底 adapter」这种东西（红线④：投影契约
// 一条不多）。而 `renderSlot('root')` 的渲染器无条件包 `<ScopeProvider scope="session-maybe">`，
// 没有 adapter 会抛 `SlotAssemblyError`——所以凡是**不装 `ui-session`** 的装配（渲染冒烟、各包夹具、
// 最小集成）都要显式装它一行。
//
// 它回答的是「这个 scope 没有绑定」，**不代表任何业务语义**（不是「没有会话」）。真实装配里
// `session` adapter 由上游 `ui-session` 行（或 `@morlay/dsh-conversation/ui` 的兜底行）提供。
import type {
  SlotScopeAdapter,
  StandardSourceBinding,
} from "@deepseek-ai/dsh-client-ui-slots/client";
import { provide } from "@morlay/zephyr";
import { Slot, SlotContribution } from "@morlay/zephyr-app/client";

/** 空绑定的 scope adapter（`key: undefined` + 空 hooks/props）。 */
export function absentScopeAdapter(): SlotScopeAdapter {
  const binding: StandardSourceBinding = { key: undefined, hooks: {}, keyedHooks: {}, props: {} };
  const source = { getSnapshot: () => binding, subscribe: () => () => {} };
  return { current: source, bindingSource: () => source };
}

/** 渲染需要一个 `session` adapter 时，这一行给出空投影（最小装配用）。 */
@Slot({ scope: { session: absentScopeAdapter() } })
export class AbsentScope extends SlotContribution {}

/**
 * 最小装配的一行：给 `session` 装空的 adapter（`renderRoot` 的前置条件）。
 *
 * 真实装配不需要它——`ui-session` 行会装真的。
 * @returns provider 清单。
 */
export const provideAbsentScope = provide([AbsentScope]);
