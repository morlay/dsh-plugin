// 孤儿 inbox splice 的修复：目标不存在的拼接按「空操作」重写（保留事件坐标）。
import type { SessionEvent } from "@morlay/dsh-session/contract";

export function orphanInboxSpliceSeqs(events: readonly SessionEvent[]): Set<number> {
  // 两条待发队列的折叠态（只关心消息 id：重复的 id 会让两跳折叠出一模一样的两条）。
  const inbox: Record<string, Array<{ id: string }>> = { "next-turn": [], "next-step": [] };
  const orphan = new Set<number>();
  for (const event of events) {
    if (event.type !== "agent/inbox/spliced") continue;
    // `data` 按事件表声明取（`target` / `start` / `removedCount` / `inserted`）：判过 `type` 之后它就有类型了。
    const { target, start, removedCount, inserted } = event.data;
    const list = inbox[target];
    if (list === undefined) {
      orphan.add(event.seq);
      continue;
    }
    const removed = removedCount ?? 0;
    const parsedInserted = inserted.map((message) => ({ id: message.id }));
    if (
      !Number.isSafeInteger(start) ||
      start < 0 ||
      start > list.length ||
      !Number.isSafeInteger(removed) ||
      removed < 0 ||
      start + removed > list.length
    ) {
      orphan.add(event.seq);
      continue;
    }
    const candidate = [...list.slice(0, start), ...parsedInserted, ...list.slice(start + removed)];
    const other = (target === "next-turn" ? inbox["next-step"] : inbox["next-turn"]) ?? [];
    const seen = new Set<string>();
    let dup = false;
    for (const message of [...candidate, ...other]) {
      if (message.id === "") continue;
      if (seen.has(message.id)) {
        dup = true;
        break;
      }
      seen.add(message.id);
    }
    if (dup) {
      orphan.add(event.seq);
      continue;
    }
    list.splice(start, removed, ...parsedInserted);
  }
  return orphan;
}

export function repairOrphanInboxSplices(events: SessionEvent[]): void {
  const orphan = orphanInboxSpliceSeqs(events);
  if (orphan.size === 0) return;
  for (const event of events) {
    if (!orphan.has(event.seq)) continue;
    if (event.type !== "agent/inbox/spliced") continue;
    event.data = {
      target: event.data.target,
      start: 0,
      removedCount: 0,
      inserted: [],
    };
  }
}
