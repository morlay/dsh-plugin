// 本包测试与用例的**会话日志夹具**：读面关心的那几类形状（surface 事件、surface 操作数、由读视图回填的派生字段）。
//
// 与 `@morlay/dsh-session/testing` 的分界：那边是**会话域**的通用夹具（`meta` / `eventOf` / `userMessage` /
// `turnLog`），是本域所有包共用的造数入口；这边只放**本包读视图**才会用到的形状，且一律用真类型铸造——
// 不靠断言把对象硬转成事件（那正是这轮要清掉的东西）。
import { SessionSeq } from "@morlay/dsh-session/contract";
import type { SessionEvent, SurfaceOp } from "@morlay/dsh-session/contract";
import { createDeveloperMessage } from "@morlay/dsh-agent";
import { userMessage } from "@morlay/dsh-session/testing";
import { recordView } from "@morlay/session-rdb";
import { isStoredEvent } from "@morlay/session-rdb";

/**
 * `replace` 型 surface 操作（`[startSeq, endSeq]` 含端点）。
 * @param startSeq - 被替换区间的起点。
 * @param endSeq - 被替换区间的终点（等于起点就是替换单个节点）。
 * @returns 契约里的 `SurfaceOp`。
 */
export function replaceOp(startSeq: number, endSeq: number): SurfaceOp {
  return { op: "replace", startSeq: SessionSeq(startSeq), endSeq: SessionSeq(endSeq) };
}

/** `append` 型 surface 操作（最常见的那一种）。 */
export const appendOp: SurfaceOp = "append";

/**
 * 一条消息类 surface 事件（`user/message`，正文是单个文本块）。
 * @param seq - 事件序号（同时也当时间用，消息 id 由它派生）。
 * @param text - 文本块内容。
 * @param surfaceOp - surface 操作（默认 `append`）。
 * @returns `user/message` 事件。
 */
export function surfaceEvent(
  seq: number,
  text: string,
  surfaceOp: SurfaceOp = appendOp,
): SessionEvent<"user/message"> {
  return { ...userMessage(seq, `m${String(seq)}`, text), surfaceOp };
}

/**
 * 上游 `agent-loop` 在工具集增删时写的 surface 事件（这里只有移除，故不带 `headerSeq`）。
 * @param seq - 事件序号（同时也当时间用）。
 * @param surfaceOp - surface 操作（默认 `append`）。
 * @returns `developer/message` 事件。
 */
export function developerRemoval(
  seq: number,
  surfaceOp: SurfaceOp = appendOp,
): SessionEvent<"developer/message"> {
  return {
    type: "developer/message",
    seq: SessionSeq(seq),
    time: seq,
    data: {
      turn: 1,
      step: 1,
      message: createDeveloperMessage({
        source: { kind: "tool-registry" },
        content: [{ type: "tool-removal", toolName: "load_workspace_dependencies" }],
      }),
    },
    surfaceOp,
  };
}

/**
 * 一条事件上的 `surfaceOp`（读视图会改写它，所以按记录读，别假定类型标签是对的）。
 * @param event - 任意一条事件。
 * @returns 原始值；没带这个字段时 `undefined`。
 */
export function surfaceOpOf(event: SessionEvent): unknown {
  return recordView(event)?.["surfaceOp"];
}

/**
 * 造一条**盘上形状**的事件（就是 `f_data` 里那份 JSON）。
 *
 * 读视图修复的输入本来就是盘上那份 JSON：有的行**故意**缺字段（缺的正是修复要补的），不可能「本来就满足」
 * `SessionEvent` 的类型。这里走与本包读路径**同一个**守卫（`isStoredEvent`），所以用例造的坏形状与真盘上
 * 的坏形状是同一类东西——不是用断言把对象硬转成事件。
 * @param raw - 一份 `{ type, seq, time, data }` 形状的 JSON。
 * @returns 按 `SessionEvent` 看的那份数据（值原样，不改写）。
 * @throws 它不是一条盘上事件（`type` / `seq` / `time` / `data` 有缺）。
 */
export function storedEventOf(raw: unknown): SessionEvent {
  if (!isStoredEvent(raw)) {
    throw new TypeError(
      "[session-rdb/testing] 造的不是一条盘上事件（缺 type / seq / time / data）",
    );
  }
  return raw;
}

/**
 * 事件 `data` 上的一个字段（用例要查的那一格）。
 *
 * 为什么按记录读而不是直接 `event.data.x`：用例常常要查「读视图**应该**补上 / 抹掉」的字段，
 * 那些格子要么在类型里是可选的，要么本来就不该出现——按记录读得到的才是运行期真值。
 * @param event - 任意一条事件。
 * @param field - `data` 上的字段名。
 * @returns 原始值；`data` 不是记录或没有这个字段时 `undefined`。
 */
export function dataFieldOf(event: SessionEvent, field: string): unknown {
  return recordView(recordView(event)?.["data"])?.[field];
}

/**
 * 一条事件上的 `sourceEventSeqs`（`recomputeReplaceProvenance` 回填的派生字段）。
 * @param event - 任意一条事件。
 * @returns 原始值；没带这个字段时 `undefined`。
 */
export function sourceEventSeqsOf(event: SessionEvent): unknown {
  return recordView(event)?.["sourceEventSeqs"];
}
