// 会话模式的两个投影：选择（`sessionMode`）与「还能不能换」（`sessionModeEditable`）。
// 都是纯 fold 的数据对象，注册走注入进来的会话投影服务。
//
// 两份都带 `wire`：客户端（`useSessions` 的 `projectionValues`）按它读会话事实。
//
// 两份定义的形状按 `./session-projection-port.ts` 的窄面写：本包的键是自有的，上不了上游那张投影表
// （上表要 `declare module` 上游包，扩展层不引上游），所以单元按运行期真用到的那几个字段描述。
import type { Session } from "@morlay/dsh-session";
import type { SessionHeader } from "@morlay/dsh-session/contract";
import { z } from "zod";
import type { LoggedEvent, UnitDefinition } from "./session-projection-port.ts";

// 本行落的会话事实：模式是在空白窗口里选的。
export const SESSION_MODE_SELECTED = "session-mode/selected";

// 本行的选择事件从 `data` 上取模式 id：`data` 是模型/日志给的 JSON，读之前收窄一次。
function selectedModeOf(event: LoggedEvent): string | undefined {
  if (event.type !== SESSION_MODE_SELECTED) return undefined;
  const data = event.data;
  if (typeof data !== "object" || data === null || !("sessionMode" in data)) return undefined;
  const mode = data.sessionMode;
  return typeof mode === "string" ? mode : undefined;
}

export const sessionModeProjection: UnitDefinition<string | null> = {
  key: "sessionMode",
  stateSchema: z.union([z.string(), z.null()]),
  init: (): string | null => null,
  apply: (state: string | null, event: LoggedEvent): string | null => selectedModeOf(event) ?? state,
  wire: {
    viewSchema: z.union([z.string(), z.null()]),
    view: (state: string | null) => state,
  },
  stateVersion: 1,
};

// 这个会话挂着哪份 agent preset。
//
// 本部署只装 ptc 那一份行清单，没有官方 roster 的多 preset 选择面：值取自会话 header（恢复 / fork 时带过来的
// 那一份），没有就是部署的那一个 id。上游 `@deepseek-ai/dsh-agent-preset-registry` 的同名单元做的就是这件事，
// 我们不引那个包（它整套是给多 preset 选择面用的）。
//
// **子代理不兜底**：它们没有自己的 preset 选择（行随父与部署的同一份清单），兜底会让上游冷恢复
// （`applyChildComposition`）以为「这个子代理有一份已保存的 preset」，进而要求 `agentPresets` 服务——
// 本部署不装 roster，于是给 idle 子代理发消息直接失败
// （`selecting a child agent preset requires the agent-presets service`）。
export function agentPresetProjection(defaultPreset: string): UnitDefinition<string | null> {
  return {
    key: "agentPreset",
    stateSchema: z.union([z.string(), z.null()]),
    // 子代理的判据是 `origin`（不是 `parentSession`：普通 fork 也可能带着它）。
    init: (header: SessionHeader) =>
      header.origin === "subagent"
        ? (header.agentPreset ?? null)
        : (header.agentPreset ?? defaultPreset),
    apply: (state: string | null) => state,
    wire: {
      viewSchema: z.union([z.string(), z.null()]),
      view: (state: string | null) => state,
    },
    stateVersion: 1,
  };
}

// 这个会话还能不能换模式：空白会话为 `true`，`turn/start` 一落库就永远 `false`。
export const sessionModeEditableProjection: UnitDefinition<boolean> = {
  key: "sessionModeEditable",
  stateSchema: z.boolean(),
  init: () => true,
  apply: (state: boolean, event: LoggedEvent): boolean => state && event.type !== "turn/start",
  wire: { viewSchema: z.boolean(), view: (state: boolean) => state },
  stateVersion: 1,
};

// 会话日志的写面：上游 `append` 的类型只认它那张事件表里的类型，本包这条事件上不了表
// （理由与投影表同一处，见 `session-projection-port.ts`），所以按「类型 + JSON 数据」写一条。
interface LogAppender {
  append(type: string, data: Record<string, unknown>): unknown;
}

function isLogAppender(value: unknown): value is LogAppender {
  return (
    typeof value === "object" &&
    value !== null &&
    "append" in value &&
    typeof value.append === "function"
  );
}

function logAppenderOf(session: Session): LogAppender {
  const value: unknown = session;
  if (isLogAppender(value)) return value;
  throw new Error("session-mode: 会话对象没有 append；上游 Session 换过实现（选择事件落不了库）");
}

// 往会话日志写一条选择事件。
export function appendSelected(session: Session, mode: string): void {
  logAppenderOf(session).append(SESSION_MODE_SELECTED, { sessionMode: mode });
}
