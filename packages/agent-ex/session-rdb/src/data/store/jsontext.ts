// `f_data` 的解码口：**唯一**一处把存储行变成 `SessionEvent`。
//
// 为什么单独一个文件：解码策略换过几次（`JSON.parse` → 试过的延迟反序列化 / BLOB 字节），将来若换成
// jsontext 风格的 scanner（只扫需要的字段、不构造完整对象），只改这里的实现，调用方不懂。
// 现在就是「一次 `JSON.parse`」：窗口读已经只读窗口那几行，延迟解析与 blob 都被实测否决（见设计记录）。
import type { SessionEvent } from "@morlay/dsh-session/contract";
import type { EventRow } from "../backend.ts";
import { rowToEvent } from "./log/rows.ts";

/** 一行的解码器。 */
export interface EventTextCodec {
  /**
   * @param row - 一行存储行（`f_data` 是 JSON 文本，坐标在列上）。
   * @returns 该行的事件（已冻结，可安全共享）。
   */
  parseRow(row: EventRow): SessionEvent;
}

/** 默认解码：`rowToEvent`（`JSON.parse` + 坐标修补），结果深冻结。 */
export const rowCodec: EventTextCodec = {
  parseRow(row) {
    return freezeEvent(rowToEvent(row));
  },
};

// 事件不可变是既有口径：解析出来的值连同它的 `data` 一起冻上。
function freezeEvent(event: SessionEvent): SessionEvent {
  if (typeof event.data === "object" && event.data !== null) Object.freeze(event.data);
  return Object.freeze(event);
}
