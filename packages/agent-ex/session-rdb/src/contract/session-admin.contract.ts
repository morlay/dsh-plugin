// `sessionAdmin` 这一组的**载荷形状**（列表 / 定位 / 修复）：wire、进程内端口与界面的读口共用同一份。
//
// 为什么在契约面：这些形状既是端点面的 wire 载荷，也是能力面（`session-rdb-store.contract.ts` 的
// `locateEvents` / `repairSession` / 行查询）的签名。契约面引端点面（`contract→endpoint`）在面矩阵里是红，
// 端点面引契约面才是允许的那条边——所以形状的 home 在这里，端点面反过来从契约面取。

/** 一条会话行：完整语料（含归档）+ 标题 + 最后活动时间。 */
export interface SessionRowsItem {
  readonly sessionId: string;
  readonly title: string | null;
  readonly origin: string | null;
  readonly cwd: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly archived: boolean;
  readonly workspace: string | null;
}

/**
 * 两段式搜索**实际走的段**：前缀（范围比较）/ 全文（LIKE %x%）/ 没走（没有搜索词，只过滤不搜）。
 *
 * 家的理由：它是 wire 上的字段（`rows` 的返回值），两端与进程内端口都要用同一份——
 * 以前端点、契约、行查询、宿主列表各抄一份联合类型，改一处就漂。
 */
export type SessionRowsSearchStage = "prefix" | "contains" | "none";

/** 事件定位的查询：文本走 LIKE（大小写不敏感），其余是列上的等值 / 区间；seq 窗口是闭区间 [fromSeq, toSeq]。 */
export interface SessionLocateRequest {
  readonly sessionId: string;
  /** 命中文本：事件行原文 LIKE %text%（大小写不敏感）。 */
  readonly text?: string;
  readonly types?: readonly string[];
  readonly role?: string;
  readonly name?: string;
  /** 事件时间的闭区间。 */
  readonly fromTime?: number;
  readonly toTime?: number;
  /** seq 窗口的闭区间；省略即整段日志。越界与两端颠倒都是显式失败（SESSION_QUERY_INVALID_WINDOW）。 */
  readonly fromSeq?: number;
  readonly toSeq?: number;
  readonly limit?: number;
}

/** 一条命中：定位只回序号与命中片段，不搬整段事件体。 */
export interface SessionLocateItem {
  readonly seq: number;
  readonly type: string;
  /** 事件行上的角色 / 名字列（没有时是 null）。 */
  readonly role: string | null;
  readonly name: string | null;
  readonly time: number;
  /** 命中片段：优先取事件语义文本，读不出来时退回到事件行原文。 */
  readonly snippet: string;
}

export interface SessionLocateValue {
  readonly sessionId: string;
  readonly items: readonly SessionLocateItem[];
  /** 命中的总条数（不受 limit 影响）。 */
  readonly total: number;
  /** 这次查询生效的 seq 窗口。 */
  readonly window: { readonly fromSeq: number; readonly toSeq: number };
}

/** 坏会话的三个修法：丢坏尾部（只保留最后一个可读边界之前）/ 整段重写 / 删除（走现有删除守卫）。 */
export type SessionRepairAction = "drop-tail" | "rewrite" | "delete";

export interface SessionRepairRequest {
  readonly sessionId: string;
  readonly action: SessionRepairAction;
}

export interface SessionRepairValue {
  readonly sessionId: string;
  readonly action: SessionRepairAction;
  /** 修完仍在日志里的事件条数 / 被丢弃的事件条数（删除修法丢掉整条会话）。 */
  readonly keptEvents: number;
  readonly droppedEvents: number;
}
