// 投影检查点的**外部形状**守卫：库里的行、旧 `storages/` 文件、JSON 往返都从这里过。
//
// 能核的是「键 → 行对象」，行的字段清单是上游 `ProjectionCheckpointRow` 的声明（运行期不存在）。
import type { ProjectionCheckpoint } from "@morlay/session-rdb/contract";
import { isRecord, recordView } from "../data/record.ts";

export function isProjectionCheckpoint(value: unknown): value is ProjectionCheckpoint {
  const record = recordView(value);
  if (record === undefined) return false;
  return Object.keys(record).every((key) => isRecord(record[key]));
}
