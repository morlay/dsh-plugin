// 浏览器半的外部形状守卫：上游 remote 的应答、`session/projections` 的原文、作用域里的服务，
// 都是**没有类型面的 JSON 或私有内存**——读它们只能先判「是不是一条记录」，再按字段收窄。
//
// 为什么不复用 `src/data/record.ts`：`data` 是宿主半（数据库面），浏览器半不跨面引它。这里只有两个十行
// 以内的纯函数，各自一份比一条跨面的依赖边更便宜（同一口径：数组也算对象，但它没有「字段」可言，排除）。
import type {
  SessionBulkDeleteItem,
  SessionBulkDeleteValue,
  SessionExportManyItem,
  SessionExportManyValue,
  SessionExportValue,
  SessionImportManyItem,
  SessionImportManyValue,
  SessionImportValue,
  SessionRowsItem,
  SessionUsageBucket,
  SessionUsageSessionRow,
  SessionUsageTotals,
  SessionUsageValue,
} from "@morlay/session-rdb/endpoint";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 记录视图（不抛）：值已经有声明类型时用它——直接 `isRecord(值)` 只会得到「声明类型 & 记录」的交集，
 * 字段读出来还是声明类型。`unknown` 进、记录出，才是线上那一段 JSON 的样子。
 *
 * @param value - 待判的值。
 * @returns 同一个对象的记录视图；不是对象时 `undefined`。
 */
export function recordView(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

// ---- wire 值的校验器（`sessionAdmin/*` 的 value） ----------------------------------------
//
// 只判**这一层真正要读的格子**：客户端从 remote 拿回来的是 `unknown`，页面要哪几格就判哪几格，
// 判不过就返回 `undefined` 由调用方折成「响应不可用」——不是「是对象就收下」。

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isTextOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isTextOrUndefined(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

/** 一条会话行（列表页读的八格）。 */
export function isSessionRowsItem(value: unknown): value is SessionRowsItem {
  const item = recordView(value);
  if (item === undefined) return false;
  return (
    isText(item["sessionId"]) &&
    isTextOrNull(item["title"]) &&
    isTextOrNull(item["origin"]) &&
    isTextOrNull(item["cwd"]) &&
    typeof item["createdAt"] === "number" &&
    typeof item["updatedAt"] === "number" &&
    typeof item["archived"] === "boolean" &&
    isTextOrNull(item["workspace"])
  );
}

/** 一批行：整批都合格才算（不合格的条目不能悄悄丢掉——那是「少了几行」的静默）。 */
export function rowsItemsOf(value: unknown): readonly SessionRowsItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every(isSessionRowsItem) ? value : undefined;
}

/** 批量动作的一条（`BatchItemResult`：哪一条、成不成、失败时哪个域码）。 */
function isBatchItem(value: unknown): value is SessionBulkDeleteItem {
  const item = recordView(value);
  if (item === undefined) return false;
  return isText(item["sessionId"]) && typeof item["ok"] === "boolean" && isTextOrUndefined(item["code"]);
}

/** 批量删除的结果。 */
export function bulkDeleteValueOf(value: unknown): SessionBulkDeleteValue | undefined {
  const items = recordView(value)?.["items"];
  if (!Array.isArray(items) || !items.every(isBatchItem)) return undefined;
  return { items };
}

/** 单条导出的结果（下载要的那两格）。 */
export function exportValueOf(value: unknown): SessionExportValue | undefined {
  const record = recordView(value);
  if (record === undefined) return undefined;
  const filename = record["filename"];
  const zip = record["zip"];
  return isText(filename) && isText(zip) ? { filename, zip } : undefined;
}

// 批量导出的一条：共同三格 + 下载要的文件名与正文（失败条没有）。
function isExportManyItem(value: unknown): value is SessionExportManyItem {
  if (!isBatchItem(value)) return false;
  const item = recordView(value);
  return item !== undefined && isTextOrUndefined(item["filename"]) && isTextOrUndefined(item["zip"]);
}

/** 批量导出的结果。 */
export function exportManyValueOf(value: unknown): SessionExportManyValue | undefined {
  const items = recordView(value)?.["items"];
  if (!Array.isArray(items) || !items.every(isExportManyItem)) return undefined;
  return { items };
}

// 批量导入的一条：成功条带新建的会话 id 与 artifact 名，失败条只有码（`sessionId` 是可选的，不是空串）。
function isImportManyItem(value: unknown): value is SessionImportManyItem {
  const item = recordView(value);
  if (item === undefined) return false;
  return (
    typeof item["ok"] === "boolean" &&
    isTextOrUndefined(item["code"]) &&
    isTextOrUndefined(item["sessionId"]) &&
    isTextOrUndefined(item["filename"])
  );
}

/** 批量导入的结果。 */
export function importManyValueOf(value: unknown): SessionImportManyValue | undefined {
  const items = recordView(value)?.["items"];
  if (!Array.isArray(items) || !items.every(isImportManyItem)) return undefined;
  return { items };
}

/** 单条导入的结果（新建出来的会话 id）。 */
export function importValueOf(value: unknown): SessionImportValue | undefined {
  const sessionId = recordView(value)?.["sessionId"];
  return isText(sessionId) ? { sessionId } : undefined;
}

// 一份用量总数（九格数字）：页面按它们排版，缺一格就是错数。
function isUsageTotals(value: unknown): value is SessionUsageTotals {
  const totals = recordView(value);
  if (totals === undefined) return false;
  return USAGE_TOTAL_FIELDS.every((field) => typeof totals[field] === "number");
}

const USAGE_TOTAL_FIELDS = [
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "reasoningTokens",
  "totalTokens",
  "turns",
  "steps",
  "userInputs",
  "toolCalls",
] as const;

// 一份用量桶：token 五格 + 归属四格。
function isUsageBucket(value: unknown): value is SessionUsageBucket {
  const bucket = recordView(value);
  if (bucket === undefined) return false;
  return (
    USAGE_TOKEN_FIELDS.every((field) => typeof bucket[field] === "number") &&
    isText(bucket["day"]) &&
    isTextOrNull(bucket["provider"]) &&
    isTextOrNull(bucket["model"]) &&
    typeof bucket["subagent"] === "boolean"
  );
}

const USAGE_TOKEN_FIELDS = [
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "reasoningTokens",
  "totalTokens",
] as const;

// 一条按会话的用量行：总数九格 + 身份四格。
function isUsageSessionRow(value: unknown): value is SessionUsageSessionRow {
  const row = recordView(value);
  if (row === undefined || !isUsageTotals(row)) return false;
  return (
    isText(row["sessionId"]) &&
    isTextOrNull(row["title"]) &&
    typeof row["subagent"] === "boolean" &&
    typeof row["archived"] === "boolean"
  );
}

/** 用量回报（总量 / 其中子代理 / 人类、按天 × 模型的桶、按会话的行）。 */
export function usageValueOf(value: unknown): SessionUsageValue | undefined {
  const record = recordView(value);
  if (record === undefined) return undefined;
  const { totals, subagent, human, buckets, sessions } = record;
  if (!isUsageTotals(totals) || !isUsageTotals(subagent) || !isUsageTotals(human)) return undefined;
  if (!Array.isArray(buckets) || !buckets.every(isUsageBucket)) return undefined;
  if (!Array.isArray(sessions) || !sessions.every(isUsageSessionRow)) return undefined;
  return { totals, subagent, human, buckets, sessions };
}
