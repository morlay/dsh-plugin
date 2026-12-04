// 编辑/重试/撤回的**下沉层**：UI 侧自己派生会话并重放输入（不再经过 `sessionEditor/*` 端点）。
//
// 两条上游能力，一次动作 = 一次派生 + N 次重放：
//   `session/create`（空前缀）/ `sessions.fork`（有前缀，**客户端面**）+ `session/prompt` × N。
// 输入走 wire 的 `prompt(PromptContentPart[])`：浏览器能提交的只有这一种（宿主侧 `agent.followup` 那一面不开放）。
//
// **归档不在这里**：它由调用方在**切到子会话之后**做（顺序见 `session-editor.store.ts`）。写在派生体里的话，
// 归档发生在「主视图还是父会话」的时候，`uiWorkspace.archiveSession` 会 `clearMain()`（把主视图清空），
// 用户看到的就是「父会话消失 → 空态 → 子会话出现」的跳。
//
// **派生走客户端面而不是原始 wire**：`sessions.fork` 在拿到子会话 id 的同一拍就把那一行植入客户端目录
// （`sessions/manager.ts` 的 `recordMutation({ kind: "placeholder" })` + `projectList()`），于是侧栏分组与
// 「切过去」都不等宿主事件流；直连 `remote.session.fork` 会让子会话晚一拍才出现在列表里 —— 那就是跳。
//
// **派生之后清一次继承来的待发输入**（`dropPending`）：上游 `fork` 只复制日志前缀，而 inbox 投影是
// `agent/inbox/spliced` 的折叠 —— 切点落在入队 / 领取之间时子会话会凭空多出一条「待发送」。那是上游的
// 副作用（`commands.fork` 里没有一行 inbox 代码），但**不在上游适配层修**（`packages/agent/AGENTS.md` ③：
// 不改变上游行为），由我们这一侧（扩展）当消费方补，走用户删一条排队消息的同一条 wire。
//
// **不替上游负责**：`create` 不回滚、投影读到什么、预设怎么选，都是上游的事。
// 这一层只做三件：调用对不对；派生后补那一清；失败让用户看见（唯一例外是「归档失败」，那是用户要看的信号，见 store）。
import type { UserMessageNode } from "@morlay/dsh-conversation/contract";
import type { PromptContentPart } from "@morlay/dsh-session/endpoint";

/**
 * 一条用户消息的内容块：就是插槽给的那份（用户能发的三种：`text` / `image` / `file`）。
 *
 * 从消息面取而不是自己声明一份：形状的 home 在上游契约里，抄一遍只会多一处会漂的声明。
 */
export type MessageContentBlock = UserMessageNode["content"][number];

/**
 * 重放一条内容块时**真正要读的那两格**：`type`，以及 text 块的 `text`。
 *
 * 声明成这个面而不是 `MessageContentBlock`：这块联合是**可合并扩展**的（别的插件能加新块），而重放只按
 * `type` 分派——把入参收窄成契约里那几个已知块，等于让「未知块」在类型上根本进不来，
 * 而那条分支正是要大声报出来的（用户消息里出现非用户块）。
 */
export interface ReplayableContentBlock {
  readonly type: string;
  /** 文本块的正文；别的块没有这一格（`toPromptParts` 只在 `type === "text"` 读它）。 */
  readonly text?: string | undefined;
}

/**
 * 用户消息的内容块 -> wire 的 prompt 内容。
 *
 * 只有 `text` 能原样重放：附件在日志里是**引用**（`attachment`），而 `prompt` 只收 base64 图片或
 * 上传回执，所以带附件的消息重放不了 —— 大声说清，不静默丢掉（丢掉的话新会话里就少一张图，
 * 而用户看不出来）。其余块类型是**上游违约**（用户消息只会有这三种），同样抛而不兜底。
 * @param content - 这条用户消息的内容块。
 * @returns prompt 的内容数组。
 * @throws 带附件（重放不了）或出现非用户块（上游违约）。
 */
export function toPromptParts(content: readonly ReplayableContentBlock[]): PromptContentPart[] {
  return content.map((block) => {
    if (block.type === "text" && block.text !== undefined) return { type: "text", text: block.text };
    if (block.type === "image" || block.type === "file") {
      throw new Error(
        `用户消息里的附件重放不了：${block.type}（日志里是引用，prompt 只收 base64 / 上传回执）`,
      );
    }
    // 内容块联合是**可合并扩展**的（别的插件能加新块）：落到这里的既不是文本也不是附件，
    // 一律大声说清——静默丢掉的话新会话里会少一块，而用户看不出来。
    throw new Error(`用户消息里有不可提交的内容块：${block.type}`);
  });
}

/** 一次派生的结果。 */
export interface DerivedSession {
  /** 动作整体生效（子会话已派生、要重放的输入已投递）。 */
  readonly applied: true;
  /** 派生出来的子会话（调用方要切到它：动作之后用户的战场在那里）。 */
  readonly sessionId: string;
}

/** 派生 + 重放要用的上游能力（客户端 `sessions.fork` + `remote.session` 面）。 */
export interface DeriveDeps {
  /** `session/create`（空前缀；不传 preset，用部署默认）。 */
  create(request: Record<string, never>): Promise<{ readonly sessionId?: string } | undefined>;
  /**
   * `sessions.fork`（有前缀；`atSeq` 是**含**切点，调用方负责 `targetSeq - 1`）。
   *
   * 客户端面而不是原始 wire：它在同一拍把子会话植入客户端目录，「切过去」与侧栏分组都不等事件流。
   */
  fork(request: {
    readonly sessionId: string;
    readonly atSeq: number;
  }): Promise<{ readonly sessionId?: string } | undefined>;
  /**
   * 清掉派生出来的子会话**继承来的**待发输入（`inbox`）。
   *
   * 上游 `session/fork` 只复制一段日志前缀，而 inbox 投影是 `agent/inbox/spliced` 的折叠：切点落在
   * 「入队」与「领取」之间时，子会话会凭空多出一条没人领的输入（界面上的「待发送」，还会在下一次唤醒时
   * 真的发给模型）。上游没有「复制 inbox」的显式代码（`commands.fork` 里一条 inbox 都不提），是副作用；
   * 但**修它不在上游适配层**（那里只做形状/接线/对齐，不改行为）：这一跳由我们（扩展侧）当消费方补，
   * 走的就是用户在 QueueDock 里删一条排队消息的同一条 wire。
   */
  dropPending(childId: string): Promise<void>;
  /** `session/prompt`（逐条重放）。 */
  prompt(request: {
    readonly requestId: string;
    readonly sessionId: string;
    readonly mode: "queue";
    readonly content: readonly PromptContentPart[];
  }): Promise<unknown>;
  /** 每条 prompt 的去重键（各铸一个：重复会让第二条被拒）。 */
  mintRequestId(): string;
}

/**
 * 派生一条子会话并重放输入。
 *
 * `atSeq === undefined` 走 `create`（空前缀：编辑第一条消息）；否则走 `fork`。
 * **归档不在这里**：调用方要在切到子会话之后再做（否则会清空主视图，见文件头）。
 * @param deps - 三个上游能力 + 一个 id 铸造器。
 * @param plan - 源会话、前缀切点、要重放的用户消息内容。
 * @returns `{ applied: true }` 与派生出来的子会话 id。
 */
export async function deriveAndReplay(
  deps: DeriveDeps,
  plan: {
    readonly sourceId: string;
    readonly atSeq: number | undefined;
    readonly replay: readonly (readonly MessageContentBlock[])[];
  },
): Promise<DerivedSession> {
  const child =
    plan.atSeq === undefined
      ? identify(await deps.create({}), "create")
      : identify(await deps.fork({ sessionId: plan.sourceId, atSeq: plan.atSeq }), "fork");
  // 顺序：清掉继承来的待发输入，**再**重放。反过来的话，那条孤儿会排在重放输入前面，先被交付给模型。
  if (plan.atSeq !== undefined) await deps.dropPending(child);
  for (const content of plan.replay) {
    await deps.prompt({
      requestId: deps.mintRequestId(),
      sessionId: child,
      mode: "queue",
      content: toPromptParts(content),
    });
  }
  return { applied: true, sessionId: child };
}

/**
 * 取上游返回的子会话 id。
 * @param created - `create` / `fork` 的返回值。
 * @param what - 端点名（报错文案用）。
 * @returns 子会话 id。
 */
function identify(created: { readonly sessionId?: string } | undefined, what: string): string {
  const sessionId = created?.sessionId;
  if (sessionId === undefined) throw new Error(`${what} 没有返回子会话 id`);
  return sessionId;
}
