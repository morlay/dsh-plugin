// 对话管理页的动作面：页面只见数据与回调，wire 与下载细节收在这里。
//
// 列表 / 删除 / 导入 / 导出 / 用量走 `sessionAdmin` 组；归档与取消归档不重复提供，
// 仍归 `uiWorkspace`（它的 __h 是归档状态的 owner）。
//
// 整理与体检**不在这里**：它们是运维动作（`sessionAdmin/{organize,consistency}`），页面上没有入口。
import { inject, Injectable } from "@morlay/zephyr";
import { SessionController } from "@morlay/dsh-conversation/contract";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { UiWorkspace } from "@morlay/dsh-conversation/contract";
import type {
  SessionBulkDeleteValue,
  SessionExportManyValue,
  SessionImportManyValue,
  SessionRowsItem,
  SessionRowsRequest,
  SessionRowsSearchStage,
  SessionUsageRange,
  SessionUsageValue,
} from "@morlay/session-rdb/endpoint";
import { SessionAdminEndpointClient } from "./session-admin.endpoint.client.ts";
import {
  bulkDeleteValueOf,
  exportManyValueOf,
  exportValueOf,
  importManyValueOf,
  importValueOf,
  recordView,
  rowsItemsOf,
  usageValueOf,
} from "../shape.ts";

// 一行会话（页面用的视图形状）：标题已兜底、工作区已摊平。
export interface ConversationManagerRow {
  readonly sessionId: string;
  readonly title: string;
  readonly origin: string | null;
  readonly updatedAt: number;
  readonly archived: boolean;
  readonly workspace: string | null;
}

export interface ConversationManagerRowsPage {
  readonly items: readonly SessionRowsItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  // 搜索实际走的段（宿主回报）：前缀没命中才退全文，页面据此标注。
  readonly searchStage?: SessionRowsSearchStage | undefined;
}

// 导入的阶段：读文件（浏览器侧编码成 base64）→ 写会话（宿主侧新建会话）。
// 页面按阶段给提示；取消走 `sessionAdmin/cancel`（见 {@link ConversationImportOptions.signal}）。
export type ConversationImportStage = "reading" | "committing";

// 作业身份的前缀与序号：wire 上的 `jobId` 由**调用方**给（宿主不铸 id），页面这一侧保证唯一即可。
let importJobSeq = 0;

function nextImportJobId(): string {
  importJobSeq += 1;
  return "conversation-import-" + String(importJobSeq);
}

// 导入只有一个意思：**新建**一个会话。端点请求里的 `sessionId`（整段覆盖已有会话）
// 是运维能力，页面不给入口。
export interface ConversationImportOptions {
  // 阶段变化时回调，页面据此换提示文案。
  readonly onStage?: (stage: ConversationImportStage) => void;
  // 取消信号：abort 时这里替它发一次 `sessionAdmin/cancel`（作业身份在这一层铸，页面不认识 wire）。
  readonly signal?: AbortSignal;
}

// 可取消的动作的选项：页面给信号，这一层把它翻成 `sessionAdmin/cancel`。
export interface ConversationCancelOptions {
  readonly signal?: AbortSignal;
}

// 页面从注入面拿到的动作（属性语法：页面解构后直接调用，不绑 this）。
export interface ConversationManagerFace {
  listRows: (query?: SessionRowsRequest) => Promise<ConversationManagerRowsPage>;
  archive: (sessionId: string) => Promise<void>;
  unarchive: (sessionId: string) => Promise<void>;
  remove: (sessionId: string) => Promise<void>;
  bulkDelete: (sessionIds: readonly string[]) => Promise<SessionBulkDeleteValue>;
  exportZip: (sessionId: string) => Promise<void>;
  // 按当前筛选结果批量导出：命中集逐页收全，再逐条落成下载。
  exportFiltered: (query?: SessionRowsRequest) => Promise<SessionExportManyValue>;
  importZip: (file: File, options?: ConversationImportOptions) => Promise<string>;
  // 批量导入：多选 zip 一次请求（`sessionAdmin/importMany`），逐条结果交回页面聚合。
  importMany: (
    files: readonly File[],
    options?: ConversationCancelOptions,
  ) => Promise<SessionImportManyValue>;
  loadUsage: (range: SessionUsageRange) => Promise<SessionUsageValue>;
}

// 带宿主错误码的失败：页面据此选本地化文案。
export class ConversationManagerRequestError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
    this.name = "ConversationManagerRequestError";
  }
}

// 解开一次 unary 结果（`{ ok, value, error }`，wire 上是 JSON）：失败折成带 code 的错误；
// 成功时把 `value` **原样**交回——各动作再用 `ui/shape.ts` 的校验器按自己的类型收窄，不在这里断言。
function unwrapValue(outcome: unknown): unknown {
  const wire = recordView(outcome);
  if (wire === undefined)
    throw new ConversationManagerRequestError("sessionAdmin 未接通", undefined);
  if (wire["ok"] === false) {
    const error = recordView(wire["error"]);
    const message = error?.["message"];
    const code = error?.["code"];
    throw new ConversationManagerRequestError(
      typeof message === "string" ? message : "请求失败",
      typeof code === "string" ? code : undefined,
    );
  }
  return wire["value"];
}

// 校验器判不过就是「响应不可用」：不把半份数据交给页面。
function unusable(what: string): never {
  throw new ConversationManagerRequestError(`${what}响应不可用`, undefined);
}

// 会话列表的一页：行与分页四格都要真（行逐条判，不合格整页不算）。
function rowsPageOf(value: unknown): ConversationManagerRowsPage {
  const record = recordView(value);
  if (record === undefined) return unusable("会话列表");
  const items = rowsItemsOf(record["items"]);
  const total = record["total"];
  const page = record["page"];
  const pageSize = record["pageSize"];
  if (items === undefined || typeof total !== "number") return unusable("会话列表");
  if (typeof page !== "number" || typeof pageSize !== "number") return unusable("会话列表");
  const stage = record["searchStage"];
  if (stage !== undefined && stage !== "prefix" && stage !== "contains" && stage !== "none") {
    return unusable("会话列表");
  }
  return { items, total, page, pageSize, ...(stage === undefined ? {} : { searchStage: stage }) };
}

// 批量导出时收 id 的一页大小：与端点的 pageSize 上限同一个数。
const EXPORT_PAGE_SIZE = 200;

// 选中的 zip 读成 base64：remote 只走 JSON，二进制要自己编码。
async function zipBase64(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    // 用事件面而不是 `onload` / `onerror` 两个属性：一次性监听器读完自己摘掉，不留在 reader 上。
    reader.addEventListener("load", () => {
      resolve(typeof reader.result === "string" ? reader.result : "");
    });
    reader.addEventListener("error", () => {
      reject(reader.error ?? new Error("failed to read the selected file"));
    });
    reader.readAsDataURL(file);
  });
  const comma = dataUrl.indexOf(",");
  return comma < 0 ? dataUrl : dataUrl.slice(comma + 1);
}

// base64 → blob：导出的 zip 从这里进浏览器下载。
function zipBlob(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: "application/zip" });
}

// 浏览器下载：blob URL + 一次性 anchor；URL 在下一轮事件循环回收。
function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

@Injectable()
export class ConversationManagerController {
  private readonly endpoint = inject(SessionAdminEndpointClient);

  private readonly workspace = inject(UiWorkspace);

  private readonly sessions = inject(SessionController);

  readonly face: ConversationManagerFace = {
    listRows: (query) => this.listRows(query ?? {}),
    archive: async (sessionId) => {
      await this.delegate(() => this.workspace.archiveSession(SessionId(sessionId)));
    },
    unarchive: async (sessionId) => {
      await this.delegate(() => this.workspace.unarchiveSession(SessionId(sessionId)));
    },
    remove: (sessionId) => this.remove(sessionId),
    bulkDelete: (sessionIds) => this.bulkDelete(sessionIds),
    exportZip: (sessionId) => this.exportZip(sessionId),
    exportFiltered: (query) => this.exportFiltered(query ?? {}),
    importZip: (file, options) => this.importZip(file, options),
    importMany: (files, options) => this.importMany(files, options),
    loadUsage: (range) => this.loadUsage(range),
  };

  private async listRows(query: SessionRowsRequest): Promise<ConversationManagerRowsPage> {
    return rowsPageOf(unwrapValue(await this.endpoint.rows(query)));
  }

  private async remove(sessionId: string): Promise<void> {
    unwrapValue(await this.endpoint.delete({ sessionId }));
    await this.refresh();
  }

  // 批量删除：整批一次请求，结果逐条交回（失败的项带码）；动作成功后重拉列表。
  private async bulkDelete(sessionIds: readonly string[]): Promise<SessionBulkDeleteValue> {
    const value = bulkDeleteValueOf(unwrapValue(await this.endpoint.bulkDelete({ sessionIds })));
    if (value === undefined) return unusable("批量删除");
    await this.refresh();
    return value;
  }

  private async exportZip(sessionId: string): Promise<void> {
    const value = exportValueOf(unwrapValue(await this.endpoint.export({ sessionId })));
    if (value === undefined) return unusable("会话导出");
    downloadBlob(zipBlob(value.zip), value.filename);
  }

  // 批量导出：先按筛选把命中集的 id 收全（列表一页一页翻），再一次性交给宿主逐条导出。
  private async exportFiltered(query: SessionRowsRequest): Promise<SessionExportManyValue> {
    const sessionIds = await this.filteredIds(query);
    if (sessionIds.length === 0) return { items: [] };
    const value = exportManyValueOf(unwrapValue(await this.endpoint.exportMany({ sessionIds })));
    if (value === undefined) return unusable("批量导出");
    for (const item of value.items) {
      // 失败条只有码：页面按整批提示聚合成一句话，不逐条弹。
      if (!item.ok || item.zip === undefined || item.filename === undefined) continue;
      downloadBlob(zipBlob(item.zip), item.filename);
    }
    return value;
  }

  // 命中集的 id：端点的每页上限是 200，筛选结果可能不止一页。
  private async filteredIds(query: SessionRowsRequest): Promise<string[]> {
    const ids: string[] = [];
    for (let page = 1; ; page += 1) {
      const value = rowsPageOf(
        unwrapValue(await this.endpoint.rows({ ...query, page, pageSize: EXPORT_PAGE_SIZE })),
      );
      for (const item of value.items) ids.push(item.sessionId);
      if (value.items.length === 0 || ids.length >= value.total) return ids;
    }
  }

  // 归档委托 workspace 域：它的失败面是自己的域码（`rpcError.code`），折成我们这一层的可读原因。
  // 只映射语义重合的那一条（未知会话 = 会话不存在）；其余码保留原文，不硬翻译跨域的词。
  private async delegate(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error: unknown) {
      // 跨域错误的失败面（`rpcError`）是 wire 上的 JSON：按记录读两格，不声明一个形状再断言。
      const rpc = recordView(recordView(error)?.["rpcError"]);
      const code = rpc?.["code"];
      if (code === "session/not-found") {
        const message = rpc?.["message"];
        throw new ConversationManagerRequestError(
          typeof message === "string" ? message : "session not found",
          "SESSION_NOT_FOUND",
        );
      }
      throw error;
    }
  }

  // 批量导入：一次请求带上全部包（remote 只走 JSON，逐条 base64），结果逐条交回页面聚合。
  // 取消在宿主侧逐条之间生效：已落成的那些留着（它们在列表里），其余一个都不动。
  private async importMany(
    files: readonly File[],
    options: ConversationCancelOptions = {},
  ): Promise<SessionImportManyValue> {
    const jobId = nextImportJobId();
    const abort = (): void => {
      void this.endpoint.cancel({ jobId });
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted === true) abort();
    try {
      const zips = await Promise.all(files.map((file) => zipBase64(file)));
      const value = importManyValueOf(unwrapValue(await this.endpoint.importMany({ zips, jobId })));
      if (value === undefined) return unusable("批量导入");
      await this.refresh();
      return value;
    } finally {
      options.signal?.removeEventListener("abort", abort);
    }
  }

  // 导入只有新建一条路：请求里不带 `sessionId`（整段覆盖是端点的能力，页面不给入口）。
  //
  // 取消：页面给一个 `AbortSignal`，这里把它翻成一次 `sessionAdmin/cancel`（宿主据此在起手前退出）。
  // 请求本身仍是 unary——中断只有另一条调用这一条通道。
  private async importZip(file: File, options: ConversationImportOptions = {}): Promise<string> {
    const jobId = nextImportJobId();
    const abort = (): void => {
      void this.endpoint.cancel({ jobId });
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    // 取消可能比请求先到（用户点得比 FileReader 快）：那就别发这一枪。
    if (options.signal?.aborted === true) abort();
    try {
      options.onStage?.("reading");
      const zip = await zipBase64(file);
      options.onStage?.("committing");
      const value = importValueOf(unwrapValue(await this.endpoint.import({ zip, jobId })));
      if (value === undefined) return unusable("会话导入");
      await this.refresh();
      return value.sessionId;
    } finally {
      options.signal?.removeEventListener("abort", abort);
    }
  }

  private async loadUsage(range: SessionUsageRange): Promise<SessionUsageValue> {
    const value = usageValueOf(unwrapValue(await this.endpoint.usage({ range })));
    if (value === undefined) return unusable("用量统计");
    return value;
  }

  // 归档状态与标题都可能变：管理动作成功即重拉列表。刷新入口在运行时可能缺席，有就调、没有就跳过。
  private async refresh(): Promise<void> {
    await this.sessions.refresh();
  }
}
