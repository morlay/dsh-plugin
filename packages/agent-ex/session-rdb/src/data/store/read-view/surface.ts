// surface 操作的读视图修复：replace 的溯源、区间钳制与 metering 的范围同步。
//
// 判据是「读出来的视图要能折叠」：坏边界降级成 append，区间按 metering 的阴影数钳住。
// 这几种字段来自盘上的 JSON，形状不可信：一律经 `recordView` 取出来逐字段判，不按声明硬读。
import { SessionSeq } from "@morlay/dsh-session/contract";
import type { SessionEvent, SurfaceEvent } from "@morlay/dsh-session/contract";
import { recordView } from "../../record.ts";

// surface 事件（带 surface 信封的那几条）：上游 `SurfaceEventType` 的运行期集合，也是 `SurfaceEvent` 的判别式。
const SURFACE_EVENT_TYPES: ReadonlySet<string> = new Set([
  "system/message",
  "developer/message",
  "user/message",
  "assistant/message",
  "tool/result",
]);

const METERING_EVENT_TYPES: ReadonlySet<string> = new Set(["compaction/summary", "compaction/prune"]);

/**
 * 这条事件是不是 surface 事件（`SurfaceEvent` 的判别式）。
 * @param event - 任意一条事件。
 * @returns 是 surface 事件时收窄成 `SurfaceEvent`（`surfaceOp` / `sourceEventSeqs` 才有意义）。
 */
export function isSurfaceEvent(event: SessionEvent): event is SurfaceEvent {
  return SURFACE_EVENT_TYPES.has(event.type);
}

function isEventSeqLike(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0)
  );
}

// `replace` 型 surfaceOp 的坐标（旧代写 `start` / `end`，当前写 `startSeq` / `endSeq`）。
function replaceOpOf(value: unknown): { startSeq: number; endSeq: number } | undefined {
  const record = recordView(value);
  if (record === undefined || record["op"] !== "replace") return undefined;
  const startSeq = record["startSeq"] ?? record["start"];
  const endSeq = record["endSeq"] ?? record["end"];
  if (!isEventSeqLike(startSeq) || !isEventSeqLike(endSeq)) return undefined;
  return { startSeq, endSeq };
}

// metering 事件的 `data`（压缩摘要 / 剪枝那份）：阴影过的事件 seq，数组元素逐项判，形状不对就当没有。
function shadowedSeqsOf(data: unknown): number[] | undefined {
  const shadowed = recordView(data)?.["shadowedSeqs"];
  if (!Array.isArray(shadowed)) return undefined;
  const seqs: number[] = [];
  for (const item of shadowed) {
    if (!isEventSeqLike(item)) return undefined;
    seqs.push(item);
  }
  return seqs;
}

// 升序的 surface 事件 seq 索引：读视图修复里的溯源（replace 的 `sourceEventSeqs` 与
// metering 的 `shadowedSeqs`）共用这一份，避免每个 replace 各扫一遍全量事件。
// 前提是输入按 seq 有序（`readLog` 与 live snapshot 都如此）。
function surfaceSeqIndex(events: readonly SessionEvent[]): number[] {
  const seqs: number[] = [];
  for (const event of events) {
    if (SURFACE_EVENT_TYPES.has(event.type)) seqs.push(event.seq);
  }
  return seqs;
}

// `[startSeq, endSeq]` 内的 surface seq（含端点），二分定位后切片。
function surfaceSeqsInRange(seqs: readonly number[], startSeq: number, endSeq: number): number[] {
  let low = 0;
  let high = seqs.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (seqs[mid]! < startSeq) low = mid + 1;
    else high = mid;
  }
  const from = low;
  high = seqs.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (seqs[mid]! <= endSeq) low = mid + 1;
    else high = mid;
  }
  return seqs.slice(from, low);
}

export function recomputeReplaceProvenance(events: SessionEvent[]): void {
  const seqs = surfaceSeqIndex(events);
  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    const record = recordView(event);
    if (record === undefined) continue;
    const replace = replaceOpOf(record["surfaceOp"]);
    if (replace === undefined) continue;
    const metering = i > 0 ? events[i - 1] : undefined;
    const shadowed =
      metering !== undefined && METERING_EVENT_TYPES.has(metering.type)
        ? shadowedSeqsOf(metering.data)
        : undefined;
    record["sourceEventSeqs"] =
      shadowed ?? surfaceSeqsInRange(seqs, replace.startSeq, replace.endSeq);
  }
}

function isDeepEqualJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => isDeepEqualJson(item, b[i]));
  }
  const aRecord = recordView(a);
  const bRecord = recordView(b);
  if (aRecord === undefined || bRecord === undefined) return false;
  const aKeys = Object.keys(aRecord);
  if (aKeys.length !== Object.keys(bRecord).length) return false;
  return aKeys.every((key) => Object.hasOwn(bRecord, key) && isDeepEqualJson(aRecord[key], bRecord[key]));
}

function toolResultRewriteContentOnly(original: SessionEvent, replacement: SessionEvent): boolean {
  // V4 起 `content` 就是结果内容本身（工具身份在消息顶层的 `toolCallId`），所以「只改结果」的
  // 重写等于「除了 `content` 之外逐字相同」。
  const originalData = recordView(original.data);
  const replacementData = recordView(replacement.data);
  if (originalData === undefined || replacementData === undefined) return false;
  const originalMessage = recordView(originalData["message"]);
  const replacementMessage = recordView(replacementData["message"]);
  if (originalMessage === undefined || replacementMessage === undefined) return false;
  if (!Array.isArray(originalMessage["content"]) || !Array.isArray(replacementMessage["content"])) {
    return false;
  }
  const rest = (data: Record<string, unknown>, message: Record<string, unknown>): unknown => ({
    ...data,
    message: { ...message, content: null },
  });
  return isDeepEqualJson(rest(originalData, originalMessage), rest(replacementData, replacementMessage));
}

export function findSurfaceRepairs(events: readonly SessionEvent[]): {
  degradeToAppend: Set<number>;
  addAppendMarker: Set<number>;
  clearSurfaceOp: Set<number>;
  clampEnd: Map<number, number>;
} {
  const nodes: number[] = [];
  const degradeToAppend = new Set<number>();
  const addAppendMarker = new Set<number>();
  const clearSurfaceOp = new Set<number>();
  const clampEnd = new Map<number, number>();
  for (let index = 0; index < events.length; index++) {
    const event = events[index]!;
    const op = recordView(event)?.["surfaceOp"];
    if (op === undefined) {
      if (SURFACE_EVENT_TYPES.has(event.type)) {
        addAppendMarker.add(event.seq);
        nodes.push(event.seq);
      }
      continue;
    }
    if (op === "append") {
      if (SURFACE_EVENT_TYPES.has(event.type)) nodes.push(event.seq);
      else clearSurfaceOp.add(event.seq);
      continue;
    }
    if (!SURFACE_EVENT_TYPES.has(event.type)) {
      clearSurfaceOp.add(event.seq);
      continue;
    }
    const replace = replaceOpOf(op);
    const startIdx = replace === undefined ? -1 : nodes.indexOf(replace.startSeq);
    let endIdx = replace === undefined ? -1 : nodes.indexOf(replace.endSeq);

    let clamped: number | undefined;
    if (replace !== undefined && startIdx !== -1 && endIdx === -1) {
      clamped = clampReplaceEnd(events, index, nodes, startIdx);
      if (clamped !== undefined) endIdx = nodes.indexOf(clamped);
    }
    const rangeOk = replace !== undefined && startIdx !== -1 && endIdx !== -1 && startIdx <= endIdx;

    const provenanceOk = event.type !== "assistant/message";
    let rewriteOk = true;
    if (rangeOk && event.type === "tool/result") {
      const shadowed = nodes.slice(startIdx, endIdx + 1);
      if (shadowed.length !== 1) {
        rewriteOk = false;
      } else {
        const original = events[shadowed[0]!];
        rewriteOk =
          original?.type === "tool/result" && toolResultRewriteContentOnly(original, event);
      }
    }
    if (!rangeOk || !rewriteOk || !provenanceOk) {
      degradeToAppend.add(event.seq);
      nodes.push(event.seq);
      continue;
    }
    if (clamped !== undefined) clampEnd.set(event.seq, clamped);
    nodes.splice(startIdx, endIdx - startIdx + 1, event.seq);
  }
  return { degradeToAppend, addAppendMarker, clearSurfaceOp, clampEnd };
}

function clampReplaceEnd(
  events: readonly SessionEvent[],
  index: number,
  nodes: readonly number[],
  startIdx: number,
): number | undefined {
  const metering = index > 0 ? events[index - 1] : undefined;
  if (metering === undefined || !METERING_EVENT_TYPES.has(metering.type)) return undefined;
  const shadowedSeqs = shadowedSeqsOf(metering.data);
  if (shadowedSeqs === undefined || shadowedSeqs.length === 0) return undefined;
  return nodes[Math.min(startIdx + shadowedSeqs.length - 1, nodes.length - 1)];
}

export function repairSurfaceOps(events: SessionEvent[]): void {
  const repairs = findSurfaceRepairs(events);
  if (
    repairs.degradeToAppend.size === 0 &&
    repairs.addAppendMarker.size === 0 &&
    repairs.clearSurfaceOp.size === 0 &&
    repairs.clampEnd.size === 0
  ) {
    return;
  }
  for (const event of events) {
    const record = recordView(event);
    if (record === undefined) continue;
    const clamped = repairs.clampEnd.get(event.seq);
    if (repairs.degradeToAppend.has(event.seq)) {
      record["surfaceOp"] = "append";
    } else if (clamped !== undefined) {
      // 记进 `clampEnd` 的那条本来就带着 replace 坐标（`findSurfaceRepairs` 只在坐标对得上时才记）。
      const replace = replaceOpOf(record["surfaceOp"]);
      if (replace === undefined) continue;
      record["surfaceOp"] = {
        op: "replace",
        startSeq: SessionSeq(replace.startSeq),
        endSeq: SessionSeq(clamped),
      };
    } else if (repairs.addAppendMarker.has(event.seq)) {
      record["surfaceOp"] = "append";
    } else if (repairs.clearSurfaceOp.has(event.seq)) {
      delete record["surfaceOp"];
    }
  }
}

export function syncMeteringRanges(events: SessionEvent[]): void {
  const seqs = surfaceSeqIndex(events);
  for (let i = 1; i < events.length; i++) {
    const metering = events[i - 1]!;
    if (!METERING_EVENT_TYPES.has(metering.type)) continue;
    const data = recordView(metering.data);
    if (data === undefined) continue;
    const replace = replaceOpOf(recordView(events[i]!)?.["surfaceOp"]);
    if (replace === undefined) continue;
    const range = recordView(data["shadowedRange"]);
    if (range?.["start"] === replace.startSeq && range["end"] === replace.endSeq) continue;
    data["shadowedRange"] = { start: replace.startSeq, end: replace.endSeq };
    data["shadowedSeqs"] = surfaceSeqsInRange(seqs, replace.startSeq, replace.endSeq);
  }
}
