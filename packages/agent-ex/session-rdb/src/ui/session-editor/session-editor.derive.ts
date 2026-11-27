// 编辑/重试/撤回的**下沉层**：UI 侧自己派生会话并重放输入（不再经过 `sessionEditor/*` 端点）。
//
// 三条上游能力，一次动作 = 一次派生 + N 次重放 + 一次归档：
//   `session/create`（空前缀）/ `session/fork`（有前缀）+ `session/prompt` × N + `workspace/archiveSession`。
// 输入走 wire 的 `prompt(PromptContentPart[])`：浏览器能提交的只有这一种（宿主侧 `agent.followup` 那一面不开放）。
//
// **不替上游负责**：`create` 不回滚、投影读到什么、预设怎么选，都是上游的事。
// 这一层只做两件：调用对不对；失败让用户看见（唯一例外是「归档失败」，那是用户要看的信号，见下）。
import type { UserMessageNode } from "@morlay/dsh-conversation/contract";
import type { PromptContentPart } from "@morlay/dsh-session/endpoint";

/**
 * 一条用户消息的内容块：就是插槽给的那份（用户能发的三种：`text` / `image` / `file`）。
 *
 * 从消息面取而不是自己声明一份：形状的 home 在上游契约里，抄一遍只会多一处会漂的声明。
 */
export type MessageContentBlock = UserMessageNode["content"][number];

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
export function toPromptParts(content: readonly MessageContentBlock[]): PromptContentPart[] {
  return content.map((block) => {
    switch (block.type) {
      case "text":
        return { type: "text", text: block.text };
      case "image":
      case "file":
        throw new Error(
          `用户消息里的附件重放不了：${block.type}（日志里是引用，prompt 只收 base64 / 上传回执）`,
        );
      default:
        throw new Error(`用户消息里有不可提交的内容块：${block.type}`);
    }
  });
}

/** 一次派生的结果。 */
export interface DerivedSession {
  /** 动作整体生效（子会话已派生、要重放的输入已投递）。 */
  readonly applied: true;
  /** 派生出来的子会话（调用方要切到它：动作之后用户的战场在那里）。 */
  readonly sessionId: string;
  /** 子会话好了、但源会话没归档：**唯一保留的「部分成功」信号**（用户要看到它，否则会当成 bug）。 */
  readonly parentArchiveFailed?: true;
}

/** 派生 + 重放要用的上游能力（UI 侧的 `remote.session` / `remote.workspace` 面）。 */
export interface DeriveDeps {
  /** `session/create`（空前缀；不传 preset，用部署默认）。 */
  create(request: Record<string, never>): Promise<{ readonly sessionId?: string } | undefined>;
  /** `session/fork`（有前缀；`atSeq` 是**含**切点，调用方负责 `targetSeq - 1`）。 */
  fork(request: {
    readonly sessionId: string;
    readonly atSeq: number;
  }): Promise<{ readonly sessionId?: string } | undefined>;
  /** `session/prompt`（逐条重放）。 */
  prompt(request: {
    readonly requestId: string;
    readonly sessionId: string;
    readonly mode: "queue";
    readonly content: readonly PromptContentPart[];
  }): Promise<unknown>;
  /** `workspace/archiveSession`。 */
  archive(request: { readonly sessionId: string }): Promise<unknown>;
  /** 每条 prompt 的去重键（各铸一个：重复会让第二条被拒）。 */
  mintRequestId(): string;
}

/**
 * 派生一条子会话并重放输入，然后归档源会话。
 *
 * `atSeq === undefined` 走 `create`（空前缀：编辑第一条消息）；否则走 `fork`。
 * @param deps - 四个上游能力 + 一个 id 铸造器。
 * @param plan - 源会话、前缀切点、要重放的用户消息内容。
 * @returns `{ applied: true }`，归档失败时带 `parentArchiveFailed`。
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
  for (const content of plan.replay) {
    await deps.prompt({
      requestId: deps.mintRequestId(),
      sessionId: child,
      mode: "queue",
      content: toPromptParts(content),
    });
  }
  try {
    await deps.archive({ sessionId: plan.sourceId });
    return { applied: true, sessionId: child };
  } catch {
    // 派生已经成功：不回滚，只把这个「部分成功」报上去（用户要看到，否则会当成 bug 重做）。
    return { applied: true, sessionId: child, parentArchiveFailed: true };
  }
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
