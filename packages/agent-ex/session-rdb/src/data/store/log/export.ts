import type { SessionEvent, SessionHeader } from "@morlay/dsh-session/contract";
import { sessionFormatCatalog } from "@morlay/dsh-session";
import type { EventRow } from "../../backend.ts";
import { recordView } from "../../record.ts";
import { isFormatEvent, isFormatHeader } from "./format-shapes.ts";
import { rowToEvent } from "./rows.ts";


export function scanRows(
  rows: readonly EventRow[],
  base = 0,
): { preserved: SessionEvent[]; tornFrom?: number } {
  // 已提交区（最后一个 `turn/end` 及之前）必须完整：坏行/断号只有在它之后才允许当作撕裂尾部丢掉。
  // 倒序只为找到这个边界，先按行类型筛（绝大多数行直接跳过），再解析候选行确认它本身可读。
  let lastTurnEnd = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row === undefined || row.fType !== "turn/end") continue;
    try {
      rowToEvent(row);
      lastTurnEnd = i;
      break;
    } catch {
      /* 这个 turn/end 自身坏掉：继续往前找上一个可读的边界。 */
    }
  }

  const preserved: SessionEvent[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row === undefined) break;
    let event: SessionEvent;
    try {
      event = rowToEvent(row);
    } catch {
      if (i <= lastTurnEnd)
        throw new Error(`corrupt session log: unparsable committed event at seq ${row.fSequence}`);
      break;
    }
    if (event.seq !== base + i) {
      if (i <= lastTurnEnd)
        throw new Error(
          `corrupt session log: seq gap in committed region (expected ${base + i}, got ${event.seq})`,
        );
      break;
    }
    preserved.push(event);
  }

  return preserved.length < rows.length
    ? { preserved, tornFrom: base + preserved.length }
    : { preserved };
}

export function toJsonlArtifact(
  meta: SessionHeader,
  inheritedEventCount: number,
  events: readonly SessionEvent[],
): string {
  const candidate = { ...meta, delegationDepth: meta.delegationDepth ?? 0 };
  if (!isFormatHeader(candidate)) {
    throw new Error(`session-rdb: 会话 ${String(meta.id)} 的 header 不是导出格式`);
  }
  const header = sessionFormatCatalog.encodeCurrentHeader(candidate, inheritedEventCount);
  const lines = [JSON.stringify(header)];
  for (const event of events) {
    if (!isFormatEvent(event)) {
      throw new Error(`session-rdb: 事件 seq ${String(event.seq)} 不是导出格式`);
    }
    lines.push(JSON.stringify(sessionFormatCatalog.encodeCurrentEvent(event)));
  }
  return lines.join("\n");
}

export function titleOfEventData(data: string): string | undefined {
  try {
    const value = recordView(JSON.parse(data));
    if (value === undefined) return undefined;
    const title = recordView(value["data"])?.["title"] ?? value["title"];
    return typeof title === "string" ? title : undefined;
  } catch {
    return undefined;
  }
}
