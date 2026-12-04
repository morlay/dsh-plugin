// 全链路用例的**宿主半**装配：真 cordis ctx + 真会话库（临时目录 sqlite）+ 真投影注册表 / 检查点 /
// 分支 / 持久化 + 真编辑编排与 wire 端点。
//
// 两处替身都属于**别的域**：模型 / agent 环的响应（`AgentDirectoryStub`：替身实现上游 `AgentRegistry` 的
// 最小子集 `get` / `list`，编辑编排的「先停 agent、再把用户输入排进重放队列」要一个目录面），与工作区
// 记录（`FakeWorkspaceRegistry`：成员归属是 workspace 域的事，本包只经 `SessionWorkspace` 端口用它）。
// 本包自己的数据面与装配全是真的。
//
// 装 `apiSession: true`（上游会话端点那一整块）时有两个坑，都是踩过的：
// ① **撤掉 `AgentDirectoryStub`**：真 `AgentRegistry` 与它同名，替身顶上去之后上游 agent 工厂挂不上，
//    装配期直接 `ctx.agents.setFactory is not a function`；
// ② **子会话是活会话**，判库之前要 `ctx.sessions.flush(childLive)`：上游 fork 的 seed 落库走 live 写路径
//    （异步批量），不 flush 会读到「库里有行、事件为 0」——看起来像间歇性失败，实际是漏了 flush。
//    （自写的派生实现是同步落库，所以这条以前不需要。）
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { provideAgent, provideWorkingDirectory } from "@morlay/dsh-agent";
import {
  AgentDirectory,
  type AssistantMessage,
  type UserMessage,
} from "@morlay/dsh-agent/contract";
import { MessageId } from "@deepseek-ai/dsh-llm";
import { Session } from "@morlay/dsh-session";
import { SessionId, type SessionEvent, type SessionHeader } from "@morlay/dsh-session/contract";
import { SessionTurnOutline } from "@morlay/dsh-session";
import { WorkspaceRegistry } from "@morlay/dsh-workspace";
import { FakeWorkspaceRegistry } from "@morlay/dsh-workspace/testing";
import { SessionWorkspaceHost, WorkspaceBroadcaster } from "@morlay/dsh-workspace/server";
import { provideAttachment } from "@morlay/dsh-attachment";
import { provideCommand } from "@morlay/dsh-command/server";
import { provideApiSession } from "@morlay/dsh-conversation/server";
import { provideSandbox } from "@morlay/dsh-sandbox";
import { SubprocessDefault } from "@morlay/dsh-shell";
import { provideStorage, provideStorageJson } from "@morlay/dsh-storage";
import { provideUpload } from "@morlay/dsh-upload";
import {
  Connection,
  RemoteAccess,
  RemoteHandlers,
  RemoteHandlersDefault,
  provideApiGateway,
  provideRemoteGroups,
  provideTypert,
} from "@morlay/zephyr-app";
import { FakeConnectionHost } from "@morlay/zephyr-app/testing";
import { SessionPersistenceRdb } from "@morlay/session-rdb";
import {
  SessionAdminEndpointDefault,
  SessionAgentControlDefault,
} from "@morlay/session-rdb/server";
import { SessionAgentControl } from "@morlay/session-rdb";
import type { App } from "@morlay/zephyr";
import { AgentLoopDefault, ToolExecutorNative } from "@morlay/dsh-agent-loop";
import { createCtx, mountRows, type MountedContext, type RowEntry, type RowList } from "./base.ts";
import { mountOnto } from "./base.ts";

/** 替身目录里那个「活着的 agent」：真会话 + 记录 followup / cancel。 */
export interface StubAgent {
  readonly id: SessionId;
  readonly session: Session;
  followup(message: UserMessage): void;
  cancel(cause: { readonly kind: "user" }, options?: { readonly keepInbox?: boolean }): void;
  whenIdle(): Promise<void>;
}

// 假模型的固定回复前缀：断言「这一轮是替身产出的」时用它。
export const MOCK_REPLY_PREFIX = "mock reply to: ";

/**
 * `agents` 服务（上游 `AgentRegistry` 的最小子集）的替身：**只**替模型的输出与 turn 推进。
 *
 * `followup` 走真会话的 `append`（事件进内存 log，随后由投影检查点的写路径落库），
 * 所以「排进队列的输入」在库里是真的 `user/message`，不是内存断言。
 */
export class AgentDirectoryStub {
  /** 每次 `followup` 收到的输入（按收到顺序；断言「排进队列」用它）。 */
  readonly followups: UserMessage[] = [];

  /** 每次 `cancel` 的会话与原因（「先停 agent 再动日志」用它）。 */
  readonly cancels: Array<{ id: SessionId; cause: { readonly kind: "user" } }> = [];

  private readonly live = new Map<SessionId, StubAgent>();

  /** 登记一个活着的 agent（本用例里会话是 live 的，才谈得上「正在跑」）。 */
  attach(session: Session): StubAgent {
    const agent: StubAgent = {
      id: session.id,
      session,
      followup: (message) => {
        this.followups.push(message);
        this.appendTurn(session, message);
      },
      cancel: (cause) => {
        this.cancels.push({ id: session.id, cause });
      },
      whenIdle: async () => {},
    };
    this.live.set(session.id, agent);
    return agent;
  }

  get(id: SessionId): StubAgent | undefined {
    return this.live.get(id);
  }

  list(): readonly StubAgent[] {
    return [...this.live.values()];
  }

  // 一轮完整的回合：turn/start → step/start → user/message → assistant/message → step/end → turn/end。
  private appendTurn(session: Session, message: UserMessage): void {
    const turn = lastTurnOf(session.snapshotEvents()) + 1;
    const intent = { surfaceOp: "append" as const };
    session.append("turn/start", { turn });
    session.append("step/start", { turn, step: 1 });
    session.append("user/message", message, intent);
    session.append(
      "assistant/message",
      { turn, step: 1, message: mockReply(message), stream: [] },
      intent,
    );
    session.append("step/end", { turn, step: 1 });
    session.append("turn/end", { turn, reason: { kind: "completed" } });
  }
}

function mockReply(message: UserMessage): AssistantMessage {
  const text = message.content
    .filter((block): block is Extract<typeof block, { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("\n");
  return Object.freeze({
    // 消息身份是品牌类型（与 fixtures 里铸消息 id 同一步）：`randomUUID` 给的是裸字符串。
    id: MessageId(randomUUID()),
    role: "assistant",
    content: Object.freeze([{ type: "text" as const, text: MOCK_REPLY_PREFIX + text }]),
    source: Object.freeze({ kind: "model", provider: "mock", model: "mock" }),
  });
}

function lastTurnOf(events: readonly SessionEvent[]): number {
  let last = 0;
  for (const event of events) {
    if (event.type === "turn/start" || event.type === "turn/end")
      last = Math.max(last, event.data.turn);
  }
  return last;
}

/**
 * 一份日志里所有 `user/message` 的文本，按日志顺序（继承来的与重放进去的都在里面）。
 *
 * 「派生 = 继承前缀 + 插入」而「被操作的那条」同时是前缀的边界和插入的内容 —— 所以「同一句在子会话里出现两次」
 * 是这个模型最自然的 bug（边界算错一格就双条）。只看插入段（`agent/inbox/spliced`）的判据看不见它。
 * @param events - 库里的日志（`host.eventsOf` 的产物）。
 * @returns 每条用户消息的文本（多块按原文拼回）。
 */
export function userTextsOf(events: readonly SessionEvent[]): string[] {
  return events.flatMap((event) =>
    event.type !== "user/message"
      ? []
      : [event.data.content.map((block) => (block.type === "text" ? block.text : "")).join("")],
  );
}

/**
 * 一个会话的**排队区**的宿主那一半：活 agent 的 inbox `next-turn` —— 上游 `QueueDock` 画的就是这一路
 * （`QueueDock.tsx:110` 读 `inbox["next-turn"]`）。`next-turn` 只有一个入口能填：
 * `session/prompt({ mode: "queue" })`（`steer` 进 `next-step`，不上排队区）。
 *
 * **另一半 `pendingSubmissions` 判不了，而且判了也是假绿**：它是**客户端** Session 快照里的本地提交回显
 * （`api/session-controller/src/client/sessions/session.ts:142`，由 `beginSubmission` 铸、`session.ts:246` 按
 * 「会话是否在跑 + 投递模式」定 `placement`），上游 README 原话是「Echoes are **Client memory only**；
 * reload and reconnect rebuild the conversation from durable events alone」—— 宿主没有这个字段。
 * 而它唯一的**生产**调用点是 composer 的 `sendSession`（`ui-conversation/src/client/service.ts:288`）：
 * 撤回 / 重试走的是 `session/prompt` 这条原始 remote，从不登记回显。
 * 更要紧的是**它进快照的前提**：回显要「Host 接受了这条 prompt」才公开（`session.ts:236-241`）—— 而「Host 收下了」
 * 的宿主侧证据就是 inbox 里那一条。所以本文件的两条判据（`queueOf` 空 + {@link pendingTextsOf} 空，后者是
 * 同一条 inbox 的**日志折叠**面，冷会话也读得到）**已经蕴含**「排队区两路都空」：没有 prompt 被收下 ⇒
 * 没有回显可以显示。要单独判那个字段本身，得挂真 composer（`apps` 的 L3 或 `dsh-conversation` 的 client 用例）
 * —— 那判的是 composer。
 *
 * 这两个判据要**拿生产形状的日志**去喂（`inboxTurnLog`）：入队 / 领取是一对 `agent/inbox/spliced`，
 * 而 `turnLog` 一条都不造 —— 用 `turnLog` 造的种子永远看不见「派生只继承了入队、丢了领取」那个 bug
 * （子会话里凭空多出一条待发输入）。
 *
 * @param host - 宿主装配。
 * @param sessionId - 会话 id。
 * @returns `next-turn` 里还没被消费的输入；会话在宿主上是**冷**的（没有活 agent）时 `undefined`
 * —— 那是「这个会话没有排队区」，不是「空」（`queueOf(...) ?? []` 两者都接受）。
 */
export function queueOf(host: Host, sessionId: string): readonly unknown[] | undefined {
  return host.ctx.agents.get(SessionId(sessionId))?.inbox.nextTurn;
}

/**
 * 一份日志里**折叠出来的**待发输入（不依赖活 agent：inbox 投影就是 `agent/inbox/spliced` 的折叠）。
 *
 * 判排队区**两路都要看**：活会话读 {@link queueOf}，冷会话（或派生出来还没起 agent 的那个）折日志。
 * 这一条同时是「入队 / 领取是否配平」的判据：派生只复制前缀，而切点 `turnStartSeq - 1` 就是那条
 * **入队**事件（`atSeq` 含切点）、**领取**却在 `turn/start` 之后，于是子会话继承一条**没人领的**输入 ——
 * 它既显示在 QueueDock 上，也会在下一次唤醒时真的发给模型。
 * @param events - 库里的日志（`host.eventsOf` 的产物）。
 * @returns `next-turn` 里仍未领取的输入文本，按日志顺序。
 */
export function pendingTextsOf(events: readonly SessionEvent[]): string[] {
  let pending: readonly UserMessage[] = [];
  for (const event of events) {
    if (event.type !== "agent/inbox/spliced" || event.data.target !== "next-turn") continue;
    pending = pending.toSpliced(
      event.data.start,
      event.data.removedCount ?? 0,
      ...event.data.inserted,
    );
  }
  return pending.map((message) =>
    message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
  );
}

/**
 * 上游会话端点那整块（`provideApiSession()` 与它依赖的宿主面）。
 *
 * 只在判「`sessionEditor/fork` 走上游 `session/fork`」时装：那条链要 `sessionQuery` / `agents` /
 * `agentDefaultModel` / 工作区解析，而 `ctx.agents.create` 还要 agent 工厂（`AgentLoopDefault`）。
 * @param enabled - 是否装这一段。
 * @returns 行清单（不装时为空）。
 */
export function apiSessionRowsOf(enabled: boolean): RowList {
  if (!enabled) return [];
  return [
    ...provideAgent(),
    ...provideWorkingDirectory(),
    // 存储枢纽与它的后端：附件 / 上传行要落自己的域（与会话持久化不是一个域）。
    ...provideStorage(),
    ...provideStorageJson(),
    // 命令注册表必须先于上传行：上游 `FileUploads` 在构造期就登记文件回执解析器。
    ...provideCommand(),
    ...provideAttachment(),
    ...provideUpload(),
    ...provideSandbox(),
    ...provideTypert(),
    ...provideApiGateway(),
    { provide: RemoteAccess, useFactory: () => allowAllAccess() },
    { provide: Connection, useFactory: () => new FakeConnectionHost() },
    SubprocessDefault,
    // 循环期：`session/fork` 走到 `ctx.agents.create` 时要工厂，缺了就是 `no agent factory registered`。
    ToolExecutorNative,
    { provide: AgentLoopDefault, config: { agents: [] } },
    ...provideApiSession(),
  ];
}

/** 准入替身：全放行（本包的用例不判准入，只判 fork 的日志语义）。 */
function allowAllAccess() {
  return {
    allows: () => true,
    decide: () => ({ allowed: true }),
    source: () => undefined,
    whenAccess: () => () => {},
    whenResourceAccess: () => () => {},
    registerPolicy: () => () => {},
    snapshotFor: () => ({}),
    follow: () => () => {},
    invalidate: () => {},
  };
}

/** 一份宿主装配。 */
export interface Host {
  readonly ctx: MountedContext;
  /** 宿主那份装配器（`clientWithTransport(app, …)` / `hostInvokerOf(app)` 都收 `App`）。 */
  readonly app: App;
  readonly root: string;
  readonly dbPath: string;
  readonly persistence: SessionPersistenceRdb;
  /** 真 wire 路由表：端点行就是往它注册的。 */
  readonly handlers: RemoteHandlers;
  /** `agents` 替身（模型 / agent 环的响应）。 */
  readonly agentDirectory: AgentDirectoryStub;
  /** 本包的控制面：它的目录来自**契约令牌**注入（不是按服务名现读）。 */
  readonly control: SessionAgentControl;
  /** `workspaceRegistry` 替身：工作区记录不归本包。 */
  readonly workspaces: FakeWorkspaceRegistry;
  /** 库里读一份日志（读库，不读内存）。 */
  eventsOf(id: string): Promise<readonly SessionEvent[]>;
  /** 库里读一份 header。 */
  headerOf(id: string): Promise<SessionHeader | undefined>;
  dispose(): Promise<void>;
}

export interface HostOptions {
  /** 复用同一个数据根（用例要「重开实例」时传它）。 */
  readonly root?: string;
  /** 装配里不给 `agents` 目录（退化路径：只重写日志、不重放）。 */
  readonly withoutAgents?: boolean;
  /**
   * 装上游会话端点那整块（`provideApiSession()` 与它依赖的宿主面）。
   * `sessionEditor/fork` 走的是上游 `session/fork`，判它就得让那一行真在场。
   */
  readonly apiSession?: boolean;
}

// 端点与编辑编排的那几行：清单在这里，装配在 base（`mountRows`）。
const endpointRows: readonly RowEntry[] = [
  SessionAgentControlDefault,
  RemoteHandlersDefault,
  // 对话管理页的动作面也走真 wire：L3 的批量删除 / 过滤 / 搜索都经它到真库。
  SessionAdminEndpointDefault,
  // 端点行的执行面由装载入口按 `@RemoteGroup` 的声明注册（`sessionAdmin/*` 就这么可调）。
  ...provideRemoteGroups(),
];

/**
 * 起一份宿主装配。
 * @param options - 数据根与是否装 agent 目录。
 * @returns 装配面。
 */
export async function startHost(options: HostOptions = {}): Promise<Host> {
  const root = options.root ?? (await mkdtemp(join(tmpdir(), "better-session-e2e-")));
  const dbPath = join(root, "sessions.sqlite");
  const ctx = createCtx();
  // 真 turnOutline 投影：撤回 / 分叉用例要看检查点水位，没有注册的投影就没有可折的单元。
  await ctx.plugin(SessionTurnOutline);
  // 工作区域：注册表是**值条目**（工作区记录不在这里造，用例要哪几个目录就在注册表上 `create` 哪几个），
  // 上面这几行是 workspace 域的宿主行（成员归属与 attach 都由 workspace 域自己给）。
  const workspaces = new FakeWorkspaceRegistry();
  const fiber = await mountOnto(ctx, {
    root,
    config: { type: "sqlite", path: dbPath },
    services: [{ provide: WorkspaceRegistry, useValue: workspaces }],
  });
  const workspaceRows = await mountRows([WorkspaceBroadcaster, SessionWorkspaceHost], {
    dataDir: root,
    ctx,
  });

  const agentDirectory = new AgentDirectoryStub();
  // 顺序 = 依赖：目录面 → agent 目录适配行 → 编辑编排（装配期注入适配行）→ wire 端点。
  // 目录面按**契约令牌**作为值条目发布：消费它的行在装配期注入的就是这一份（`inject.optional`）。
  const wired = await mountRows(
    [...endpointRows, ...apiSessionRowsOf(options.apiSession === true)],
    {
      dataDir: root,
      ctx,
      // 装上上游那整块时目录面由它自己给（它带真 `AgentRegistry`）：再顶替身，`setFactory` 就不在，
      // 上游 agent 工厂挂不上。
      services:
        options.withoutAgents === true || options.apiSession === true
          ? []
          : [{ provide: AgentDirectory, useValue: agentDirectory }],
    },
  );
  // 面的取法与消费方一致：按契约令牌拿，不按行的构造面拿。
  const handlers = wired.get(RemoteHandlers);
  const control = wired.get(SessionAgentControl);

  const persistence = fiber.persistence;
  return {
    ctx: fiber.ctx,
    app: wired.app,
    root,
    dbPath,
    persistence,
    handlers,
    agentDirectory,
    control,
    workspaces,
    async eventsOf(id) {
      const reader = await persistence.open(SessionId(id), "read");
      try {
        return (await reader.read()).events;
      } finally {
        await reader.close();
      }
    },
    async headerOf(id) {
      const reader = await persistence.open(SessionId(id), "read").catch(() => undefined);
      if (reader === undefined) return undefined;
      try {
        return reader.header;
      } finally {
        await reader.close();
      }
    },
    async dispose() {
      await wired.dispose().catch(() => undefined);
      await workspaceRows.dispose().catch(() => undefined);
      await fiber.dispose();
      if (options.root === undefined) {
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}
