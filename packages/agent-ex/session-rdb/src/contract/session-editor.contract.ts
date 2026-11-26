// 编辑编排的契约：六条动作（编辑 / 重掷 / 重试 / 撤回 / 分叉 / 回退）的语义在这里，日志怎么改在实现里。
import { Injectable } from "@morlay/zephyr";
import type { BranchBoundary } from "../endpoint/branch.ts";
import type {
  SessionEditRequest,
  SessionEditorValue,
  SessionRecallRequest,
  SessionRerollRequest,
  SessionRetryRequest,
} from "../endpoint/session-editor-endpoint.ts";

@Injectable({ name: "sessionEditor" })
export abstract class SessionEditor {
  abstract readBranchPrefix(
    id: string,
    atSeq?: number,
    mode?: "after" | "before",
    signal?: AbortSignal,
  ): Promise<BranchBoundary>;

  /**
   * 从某个前缀派生一条子会话（走上游 `session/fork`）。
   * @param sourceId - 源会话。
   * @param atSeq - 精确包含的切点（省略时由上游取最新已完成的前缀）。
   * @param signal - 取消信号。
   * @returns 子会话 id（上游铸）。
   */
  abstract fork(sourceId: string, atSeq?: number, signal?: AbortSignal): Promise<string>;

  abstract rewind(id: string, toBoundary: number, signal?: AbortSignal): Promise<void>;

  abstract edit(request: SessionEditRequest, signal?: AbortSignal): Promise<SessionEditorValue>;

  abstract reroll(request: SessionRerollRequest, signal?: AbortSignal): Promise<SessionEditorValue>;

  abstract retry(request: SessionRetryRequest, signal?: AbortSignal): Promise<SessionEditorValue>;

  abstract recall(request: SessionRecallRequest, signal?: AbortSignal): Promise<SessionEditorValue>;
}
