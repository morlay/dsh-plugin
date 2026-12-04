import { localDayKey } from "../../usage.ts";
import { recordView } from "../../record.ts";

// 行形状家在 `contract/`（最底层）：`BackendTx` 的签名要它，而 data 是 contract 的下层。
export type { EventUsageRow } from "@morlay/session-rdb/contract";
import type { EventUsageRow } from "@morlay/session-rdb/contract";

function numericField(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function textField(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

// 一条事件行的用量（只有带 `usage` 的 `assistant/message` 才有；没有用量时为 undefined）：写路径据此记录
// `t_event_usage`，统计因此不必逐行解析 JSON，两种 `f_data` 结构（带信封 / 老格式）都认。读侧维度一起物化：
// 本地日由事件时间算，`f_referenced` 直接 1（这一批事件行与桥接行同事务），`f_subagent` 取写入它的会话是否子代理。
// `f_data` 是盘上的 JSON：信封、`usage`、`message.source` 都经记录视图取，形状不对就当没有用量。
export function usageRowOf(
  event: {
    fEventId: string;
    fCreatedAt: number;
    fType: string;
    fData: string;
  },
  subagent: boolean,
): EventUsageRow | undefined {
  if (event.fType !== "assistant/message") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(event.fData);
  } catch {
    return undefined;
  }
  const stored = recordView(parsed);
  if (stored === undefined) return undefined;
  // 带信封的那一种把 payload 放在 `data` 下；老格式整份就是 payload。
  const payload = stored["data"];
  const envelope = payload === undefined || payload === null ? stored : recordView(payload);
  if (envelope === undefined) return undefined;
  const usage = recordView(envelope["usage"]);
  if (usage === undefined) return undefined;
  const source = recordView(recordView(envelope["message"])?.["source"]);
  const row: EventUsageRow = {
    fEventId: event.fEventId,
    fCreatedAt: event.fCreatedAt,
    fDay: localDayKey(event.fCreatedAt),
    fProvider: textField(source?.["provider"]),
    fModel: textField(source?.["model"]),
    fReferenced: 1,
    fSubagent: subagent ? 1 : 0,
    fInputTokens: numericField(usage["inputTokens"]),
    fOutputTokens: numericField(usage["outputTokens"]),
    fCacheReadTokens: numericField(usage["cacheReadTokens"]),
    fReasoningTokens: numericField(usage["reasoningTokens"]),
    fTotalTokens: numericField(usage["totalTokens"]),
  };
  return row;
}
