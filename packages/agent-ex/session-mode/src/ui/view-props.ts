// 视图从位置渲染那里拿到的 props：会话身份与可选的会话状态读面。
//
// 只声明本包真正用到的那几个（位置渲染会带更多，用不到的不列）。
import type { SessionModeStore } from "./session-mode.store.ts";

/** 会话目录快照里本包要的那一段：按会话 id 取一条投影值。 */
export interface SessionListState {
  readonly byId: Record<string, { projectionValues?: Record<string, unknown> }>;
}

/**
 * 视图要用到的 store 面：读清单 / 读生效态 / 四种写口。
 *
 * 声明成这个方法面而不是类本身：容器注入真实现（它满足这一面），用例给替身时也只按这几个方法写，
 * 两边都不必为"凑齐一个类"去断言。
 */
export type SessionModeStoreFace = Pick<
  SessionModeStore,
  "loadRoster" | "loadActive" | "select" | "patch" | "applyConfig" | "saveConfig" | "remove"
>;

/**
 * 上游 `ui-session` 的会话状态读面（`useSessions`）：`<Selected>(selector) => Selected`。
 *
 * 形状照上游 `SnapshotSelectorHook` 写（选择器的返回值原样给出），所以读到的值带着类型——
 * 调用点不需要再断言一次。
 */
export type SessionSnapshotSelector = <Selected>(
  selector: (state: SessionListState) => Selected,
) => Selected;

export interface SessionModeViewProps {
  readonly sessionId?: string | undefined;
  // 上游 `ui-conversation` 的会话状态读面（`useSessions(selector)`）：面板用它跟模式变化。
  readonly useSessions?: SessionSnapshotSelector | undefined;
}

// 从会话目录快照里读一条投影值（上游 `useSessions` 的 selector 入参）：投影值本身是 `unknown`。
function projectionOf(
  state: SessionListState,
  sessionId: string | undefined,
  key: string,
): unknown {
  return sessionId === undefined ? undefined : state.byId[sessionId]?.projectionValues?.[key];
}

/**
 * 读一条"字符串或没有"的投影（`sessionMode` / `agentPreset`）：不是字符串就当没有。
 * @param state - 会话目录快照。
 * @param sessionId - 读哪个会话。
 * @param key - 投影键。
 * @returns 投影值里的字符串，或 `undefined`。
 */
export function projectionTextOf(
  state: SessionListState,
  sessionId: string | undefined,
  key: string,
): string | undefined {
  const value = projectionOf(state, sessionId, key);
  return typeof value === "string" ? value : undefined;
}

/**
 * 读一条布尔投影（`sessionModeEditable`）：不是布尔就当没有。
 * @param state - 会话目录快照。
 * @param sessionId - 读哪个会话。
 * @param key - 投影键。
 * @returns 投影值里的布尔，或 `undefined`。
 */
export function projectionFlagOf(
  state: SessionListState,
  sessionId: string | undefined,
  key: string,
): boolean | undefined {
  const value = projectionOf(state, sessionId, key);
  return typeof value === "boolean" ? value : undefined;
}

/** 没有会话状态读面时（测试、没装会话行的宿主）：选择器按空快照算，读到的都是"没有"。 */
export const NO_SESSIONS: SessionSnapshotSelector = (selector) => selector({ byId: {} });

// 从 `this.viewProps`（`unknown`）里读出本包的 props。
export function viewPropsOf(value: unknown): SessionModeViewProps {
  return (typeof value === "object" && value !== null ? value : {});
}
