import {
  SESSION_FORMAT_VERSION,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
} from "@morlay/dsh-session/contract";
import { createSessionFormatCatalogWithChildren } from "@morlay/dsh-session";
import type { SessionFormatCatalog } from "@morlay/dsh-session/contract";
import type { EventRow, SessionRow } from "../../backend.ts";
import { normalizeToCurrentShape, repairRequestHeaders } from "./index.ts";
import { rowToMeta } from "../log/rows.ts";
import { scanRows } from "../log/export.ts";
import { isSessionEvent, isSessionHeader } from "../log/format-shapes.ts";
import { recordView } from "../../record.ts";

function physicalHeader(row: SessionRow): Record<string, unknown> {
  const common = {
    type: "session",
    version: row.fVersion,
    id: row.fSessionId,
    createdAt: row.fCreatedAt,
    ...(row.fCwd !== null ? { cwd: row.fCwd } : {}),
    ...(row.fParentSession !== null ? { parentSession: row.fParentSession } : {}),
    ...(row.fOrigin !== null ? { origin: row.fOrigin } : {}),
    delegationDepth: row.fDelegationDepth ?? 0,
    ...(row.fAgentPreset !== null ? { agentPreset: row.fAgentPreset } : {}),
  };

  return row.fVersion < 2
    ? { ...common, ...(row.fSeedLength !== null ? { seedLength: row.fSeedLength } : {}) }
    : { ...common, isSeeded: row.fSeedLength !== null };
}

function physicalEvent(row: EventRow): Record<string, unknown> {
  const stored: unknown = JSON.parse(row.fData);
  // 老格式的 `f_data` 只存 payload（坐标在列上），当前格式自带 `type` + `data` 信封：两种都认。
  const envelope = recordView(stored);
  const full = envelope !== undefined && typeof envelope["type"] === "string" && "data" in envelope;
  const surfaceOp: unknown = row.fSurfaceOp === null ? undefined : JSON.parse(row.fSurfaceOp);
  return {
    type: row.fType,
    seq: row.fSequence,
    time: row.fCreatedAt,
    data: full && envelope !== undefined ? envelope["data"] : stored,
    ...(surfaceOp === undefined ? {} : { surfaceOp }),
  };
}

// 读旧格式用的 catalog：v3→v4 这条边要求显式子会话证据，本仓库声明**无子会话证据**——v3 的目录事实由父会话
// 自己在成功路径上写成 `subagent/catalog` 事件，迁移的 child evidence 只是补偿入口；见
// ADR-跟随上游session-format-v4。
export const restoreCatalog: SessionFormatCatalog = createSessionFormatCatalogWithChildren([]);

export function convertLegacyRows(
  row: SessionRow,
  eventRows: readonly EventRow[],
): { meta: SessionHeader; inheritedEventCount: number; events: SessionEvent[] } {
  const restore = restoreCatalog.createRestore(physicalHeader(row), {
    recovery: "strict",
    validation: "transformed",
  });
  for (const eventRow of eventRows) {
    restore.decodeRow(physicalEvent(eventRow));
  }
  const artifact = restore.finish();
  // 迁移链（`recovery: "strict"`）出来的 artifact 已经校验过：两套同形类型之间认一次，不改写任何字段。
  const { header } = artifact;
  if (!isSessionHeader(header)) {
    throw new Error(`session-rdb: 迁移出的会话 "${row.fSessionId}" 的 header 形状不对`);
  }
  const events: SessionEvent[] = [];
  for (const event of artifact.events) {
    if (!isSessionEvent(event)) {
      throw new Error(`session-rdb: 迁移出的会话 "${row.fSessionId}" 里有不成形的事件`);
    }
    events.push(event);
  }
  return {
    meta: header,
    inheritedEventCount: artifact.inheritedEventCount,
    events,
  };
}

export function isLegacyVersion(version: number): boolean {
  return version < SESSION_FORMAT_VERSION;
}

export function adoptLegacyRows(
  row: SessionRow,
  eventRows: readonly EventRow[],
): {
  meta: SessionHeader;
  inheritedEventCount: number;
  events: SessionEvent[];
  tornFrom?: number;
} {
  const { preserved, tornFrom } = scanRows(eventRows, 0);

  // 回退视图要独立扛住 v4 的校验：迁移链（严格）拒绝的那些旧形状在这里按字段归一
  // （system 消息的 source、tool/result 的消息形状、自造事件类型的 ignorable 信封）。
  repairRequestHeaders(preserved);
  normalizeToCurrentShape(preserved);
  return {
    meta: { ...rowToMeta(row), version: SESSION_FORMAT_VERSION },

    inheritedEventCount: Math.min(row.fSeedLength ?? 0, preserved.length),
    events: preserved,
    ...(tornFrom !== undefined ? { tornFrom } : {}),
  };
}

export type { SessionId };
