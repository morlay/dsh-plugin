import { SESSION_FORMAT_VERSION, SessionId, SessionSeq } from "@morlay/dsh-session/contract";
import type { InsertRow, RowOf } from "@morlay/zephyr-rdb";
import { sessions } from "../../entities/index.ts";
import type { SessionEvent, SessionHeader, SurfaceOp } from "@morlay/dsh-session/contract";
import type { SessionStorageMetadata } from "@morlay/dsh-session-persistence/contract";
import type { EventRow, SessionRow } from "../../backend.ts";
import { recordView } from "../../record.ts";

// `f_surface_op` 是盘上的 JSON：只认 `"append"` 与 `{ op: "replace", startSeq, endSeq }` 两种，
// 别的形状说明写入方与本读取方不是同一代，报出来（返回 `"append"` 会让「替换」静默变成「追加」）。
function surfaceOpOf(value: unknown): SurfaceOp {
  if (value === "append") return "append";
  const record = recordView(value);
  if (record !== undefined && record["op"] === "replace") {
    // 旧代写的是 `start` / `end`，当前写 `startSeq` / `endSeq`：两个都认。
    const startSeq = record["startSeq"] ?? record["start"];
    const endSeq = record["endSeq"] ?? record["end"];
    if (typeof startSeq === "number" && typeof endSeq === "number") {
      return { op: "replace", startSeq: SessionSeq(startSeq), endSeq: SessionSeq(endSeq) };
    }
  }
  throw new Error(`session-rdb: 无法识别的 surfaceOp（${JSON.stringify(value)}）`);
}

// 会话行的 `f_origin` 只有一种取值（列上没有 CHECK，靠这里守）：别的字符串是脏数据，报出来。
function originOf(origin: string): "subagent" {
  if (origin !== "subagent") {
    throw new Error(`session-rdb: stored session origin must be 'subagent', got '${origin}'`);
  }
  return origin;
}

// `f_data` 是盘上的 JSON（durable 边界）：能核的是「这一条像一条事件」——`type` 是非空字符串、
// `seq` / `time` 是安全整数、带 `data`。事件表（`SessionEventMap`）的字段清单在运行期不存在（那是上游的
// 声明），逐字段核要走格式目录的解码器（`read-view/legacy.ts` 的迁移路径），冷读几万行承受不起。
// 核不过就 fail loud：半个事件比报错更难查。
export function isStoredEvent(value: unknown): value is SessionEvent {
  const record = recordView(value);
  if (record === undefined) return false;
  const type = record["type"];
  if (typeof type !== "string" || type === "") return false;
  const seq = record["seq"];
  const time = record["time"];
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return false;
  if (typeof time !== "number" || !Number.isSafeInteger(time)) return false;
  return "data" in record;
}

export function rowToMeta(row: SessionRow): SessionHeader {
  if (!Number.isSafeInteger(row.fCreatedAt) || row.fCreatedAt < 0) {
    throw new Error("stored session createdAt must be a non-negative safe integer");
  }
  return {
    // 行里的 `f_version` 可能落后（旧库）：header 声明的是**按当前格式读出来**的版本——旧代判定一律看
    // `row.fVersion` 与 `isLegacyVersion`，迁移 / 回退视图在自己的路径上把版本改写成当前版本。
    version: SESSION_FORMAT_VERSION,
    id: SessionId(row.fSessionId),
    createdAt: row.fCreatedAt,
    ...(row.fCwd !== null ? { cwd: row.fCwd } : {}),
    ...(row.fParentSession !== null ? { parentSession: SessionId(row.fParentSession) } : {}),
    isSeeded: row.fSeedLength !== null,
    ...(row.fOrigin !== null ? { origin: originOf(row.fOrigin) } : {}),
    ...(row.fDelegationDepth === null ? {} : { delegationDepth: row.fDelegationDepth }),
    ...(row.fAgentPreset === null ? {} : { agentPreset: row.fAgentPreset }),
  };
}

/** 新建会话行（列名即表定义里的列，值全部显式给出）。 */
export function sessionInsertColumns(
  storage: SessionStorageMetadata,
  incarnation: string,
): InsertRow<RowOf<typeof sessions>> {
  return {
    ...sessionHeaderColumns(storage),
    f_session_id: storage.meta.id,
    f_head_event_id: "",
    f_head_sequence: -1,
    f_incarnation: incarnation,
    f_revision: 0,
  };
}

/** header 的八列（`upsert` 时「变了的列才写」判据也用它）。 */
export function sessionHeaderColumns(storage: SessionStorageMetadata): {
  f_version: number;
  f_created_at: number;
  f_cwd: string | null;
  f_parent_session: string | null;
  f_seed_length: number | null;
  f_origin: string | null;
  f_delegation_depth: number | null;
  f_agent_preset: string | null;
} {
  const meta = storage.meta;
  return {
    f_version: meta.version,
    f_created_at: meta.createdAt,
    f_cwd: meta.cwd ?? null,
    f_parent_session: meta.parentSession ?? null,
    f_seed_length: meta.isSeeded ? storage.inheritedEventCount : null,
    f_origin: meta.origin ?? null,
    f_delegation_depth: meta.delegationDepth ?? null,
    f_agent_preset: meta.agentPreset ?? null,
  };
}

export function rowToEvent(row: EventRow): SessionEvent {
  const surfaceOp = row.fSurfaceOp === null ? undefined : surfaceOpOf(JSON.parse(row.fSurfaceOp));
  const stored: unknown = JSON.parse(row.fData);
  if (isStoredEvent(stored)) {
    // 直接改写出参而不是 `{...stored}`：冷读一页就是几万次，spread 在这里是纯开销。
    const record = recordView(stored);
    if (record !== undefined) {
      record["seq"] = SessionSeq(row.fSequence);
      record["time"] = row.fCreatedAt;
      if (surfaceOp !== undefined) record["surfaceOp"] = surfaceOp;
    }
    return stored;
  }
  // 旧代的 `f_data` 只存 `data`（坐标全在列上）：用列拼一条再判一次形状。
  const rebuilt: unknown = {
    type: row.fType,
    seq: row.fSequence,
    time: row.fCreatedAt,
    data: stored,
    ...(surfaceOp === undefined ? {} : { surfaceOp }),
  };
  if (!isStoredEvent(rebuilt)) {
    throw new Error(`session-rdb: 事件行 '${row.fEventId}' 的 f_data 不是一条事件`);
  }
  return rebuilt;
}
