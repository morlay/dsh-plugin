// 把 `<dshHome>/storages/*.json` 读进 RDB：workspace 文档（workspaces 表 + global）与投影检查点。
//
// 从源包 `session-rdb/src/import-storages.ts` 搬来。为什么是一次性脚本而不是装配行：这是换后端时
// 的搬运路径，源部署跑过一次就不再写 `storages/`——版本号盖进 `t_storage_units`，之后的域层按
// 「已接管」读回，不会再把旧文件搬第二遍。
//
// 文件是别人写的 JSON：字段形状一律在这里判（判不过就丢这一条 / 报错），不往下游交半份记录。
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { SessionId } from "@morlay/dsh-session/contract";
import type { ProjectionCheckpoint, StorageRepository } from "@morlay/session-rdb/contract";
import { isRecord, recordView } from "../data/record.ts";
import { isProjectionCheckpoint } from "./checkpoint-shape.ts";

interface ImportedProjcache {
  sessionId: SessionId;
  rows: ProjectionCheckpoint;
}

export interface StoragesImportResult {
  workspaces: number;

  workspaceState: boolean;

  projcache: number;
}

export interface StoragesImportOptions {
  dshHome: string;
}

const WORKSPACE_UNIT = "workspace";

/** workspace 文档当前的版本（写进 `t_storage_units` 的就是它）。 */
const WORKSPACE_UNIT_VERSION = 2;

/** workspace 文档接受的版本集（写进 `t_storage_units` 的是第一个，也是当前版本）。 */
export const WORKSPACE_UNIT_VERSIONS: ReadonlySet<number> = new Set([WORKSPACE_UNIT_VERSION]);

const PROJCACHE_UNIT = "session_projcache";

/** 投影检查点文档当前的版本。 */
const PROJCACHE_UNIT_VERSION = 7;

/** 投影检查点文档接受的版本集（`7` 是当前版本，`3`–`6` 是历史形状）。 */
export const PROJCACHE_UNIT_VERSIONS: ReadonlySet<number> = new Set([
  PROJCACHE_UNIT_VERSION,
  3,
  4,
  5,
  6,
]);

function checkpointOf(record: Record<string, unknown>, what: string): ProjectionCheckpoint {
  const rows = record["rows"] ?? {};
  if (!isProjectionCheckpoint(rows)) {
    throw new Error(`session-rdb: ${what} 的投影检查点不是「键 → 行对象」`);
  }
  return rows;
}

/**
 * 把一份 `storages/` 文件树搬进 RDB。
 *
 * @param repository - 目标库的 storage 面（与会话表同一个库）。
 * @param options - `dshHome`（`storages/` 的父目录）。
 * @returns 搬进去的条数（workspace 记录 / global 是否搬了 / 投影检查点条数）。
 */
export async function importStorages(
  repository: StorageRepository,
  options: StoragesImportOptions,
): Promise<StoragesImportResult> {
  const storagesRoot = join(options.dshHome, "storages");
  const result: StoragesImportResult = { workspaces: 0, workspaceState: false, projcache: 0 };

  const workspaceDocument = await readJson(join(storagesRoot, WORKSPACE_UNIT + ".json"));
  if (workspaceDocument !== undefined) {
    const tables = unitTables(workspaceDocument, WORKSPACE_UNIT, WORKSPACE_UNIT_VERSIONS);
    await repository.insertUnitVersion(WORKSPACE_UNIT, WORKSPACE_UNIT_VERSION);
    const workspaces = recordView(tables["workspaces"]) ?? {};
    for (const [id, record] of Object.entries(workspaces)) {
      await repository.putDomainRecord("workspace", "workspaces", id, record);
      result.workspaces += 1;
    }
    const global = workspaceDocument["global"];
    if (global !== undefined && global !== null) {
      await repository.writeDomainGlobal("workspace", global);
      result.workspaceState = true;
    }
  }

  const projcacheEntries = await readProjcacheEntries(storagesRoot);
  if (projcacheEntries.length > 0) {
    await repository.insertUnitVersion(PROJCACHE_UNIT, PROJCACHE_UNIT_VERSION);
    for (const entry of projcacheEntries) {
      await repository.putProjcache(entry.sessionId, entry.rows);
      result.projcache += 1;
    }
  }

  return result;
}

// 读一份 JSON 文档：不存在返回 undefined，存在但不是对象就报错（半个文档比没有更难查）。
async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error: unknown) {
    if (recordView(error)?.["code"] === "ENOENT") return undefined;
    throw error;
  }
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error(`session-rdb: ${path} 不是一份 JSON 对象`);
  return parsed;
}

function unitTables(
  document: Record<string, unknown>,
  name: string,
  versions: ReadonlySet<number>,
): Record<string, unknown> {
  const unit = recordView(document["unit"]);
  if (unit?.["name"] !== name) {
    throw new Error("storages document is not the '" + name + "' unit");
  }
  const version = unit["version"];
  if (typeof version !== "number" || !versions.has(version)) {
    throw new Error(
      "storages document '" +
        name +
        "' is stamped version " +
        String(version) +
        ", not in the accepted set",
    );
  }
  const tables = recordView(document["tables"]);
  if (tables === undefined) {
    throw new Error("storages document '" + name + "' has no tables object");
  }
  return tables;
}

async function readProjcacheEntries(storagesRoot: string): Promise<ImportedProjcache[]> {
  const entries: ImportedProjcache[] = [];
  const sessionsDir = join(storagesRoot, PROJCACHE_UNIT, "sessions");
  let files: string[];
  try {
    files = (await readdir(sessionsDir)).filter((name) => name.endsWith(".json")).sort();
  } catch (error: unknown) {
    if (recordView(error)?.["code"] !== "ENOENT") throw error;
    return readLegacyProjcache(join(storagesRoot, PROJCACHE_UNIT + ".json"));
  }
  for (const file of files) {
    const document = await readJson(join(sessionsDir, file));
    if (document === undefined) continue;
    const version = document["version"];
    if (typeof version !== "number" || !PROJCACHE_UNIT_VERSIONS.has(version)) {
      continue;
    }
    const record = recordView(document["record"]);
    if (record === undefined) continue;
    const rows = record["rows"] ?? {};
    if (!isProjectionCheckpoint(rows)) continue;
    entries.push({ sessionId: SessionId(file.slice(0, -".json".length)), rows });
  }
  return entries;
}

async function readLegacyProjcache(path: string): Promise<ImportedProjcache[]> {
  const document = await readJson(path);
  if (document === undefined) return [];
  const tables = unitTables(document, PROJCACHE_UNIT, PROJCACHE_UNIT_VERSIONS);
  const sessions = recordView(tables["sessions"]) ?? {};
  const entries: ImportedProjcache[] = [];
  for (const [sessionId, record] of Object.entries(sessions)) {
    entries.push({
      sessionId: SessionId(sessionId),
      rows: checkpointOf(recordView(record) ?? {}, `${sessionId}.json`),
    });
  }
  return entries;
}
