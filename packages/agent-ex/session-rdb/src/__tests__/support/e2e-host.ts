// 全链路用例的**宿主半**装配：真 cordis ctx + 真会话库（临时目录 sqlite）+ 真投影注册表 / 检查点 /
// 分支 / 持久化 + 真编辑编排与 wire 端点。
//
// 两处替身都属于**别的域**：模型 / agent 环的响应（`AgentDirectoryStub`：替身实现上游 `AgentRegistry` 的
// 最小子集 `get` / `list`，编辑编排的「先停 agent、再把用户输入排进重放队列」要一个目录面），与工作区
// 记录（`FakeWorkspaceRegistry`：成员归属是 workspace 域的事，跨工作区复制只组合它的 `attach`）。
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
import {
  Session,
  SessionId,
  type SessionEvent,
  type SessionHeader,
} from "@morlay/dsh-session/contract";
import { SessionTurnOutline } from "@morlay/dsh-session";
import { WorkspaceRegistry } from "@morlay/dsh-workspace";
import { FakeWorkspaceRegistry } from "@morlay/dsh-workspace/testing";
import {
  SessionWorkspaceCopyHost,
  SessionWorkspaceHost,
  WorkspaceBroadcaster,
} from "@morlay/dsh-workspace/server";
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
  provideTypert,
} from "@morlay/zephyr-app";
import { FakeConnectionHost } from "@morlay/zephyr-app/testing";
import { SessionPersistenceRdb } from "@morlay/session-rdb";
import {
  SessionAdminEndpointDefault,
  SessionAgentControlDefault,
  SessionEditorEndpointDefault,
} from "@morlay/session-rdb/server";
import { SessionAgentControl, SessionEditor, SessionEditorDefault } from "@morlay/session-rdb";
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
    session.append("user/message", message, intent as never);
    session.append(
      "assistant/message",
      { turn, step: 1, message: mockReply(message), stream: [] },
      intent as never,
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
    id: randomUUID(),
    role: "assistant",
    content: Object.freeze([{ type: "text", text: MOCK_REPLY_PREFIX + text }]),
    source: Object.freeze({ kind: "model", provider: "mock", model: "mock" }),
  }) as AssistantMessage;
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
    ToolExecutorNative as RowEntry,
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
  /** 真编辑编排（`sessionEditor` 面）。 */
  readonly editor: SessionEditorDefault;
  /** `agents` 替身（模型 / agent 环的响应）。 */
  readonly agentDirectory: AgentDirectoryStub;
  /** 本包的控制面：它的目录来自**契约令牌**注入（不是按服务名现读）。 */
  readonly control: SessionAgentControl;
  /** `workspaceRegistry` 替身：工作区记录不归本包，跨工作区复制只调它的 `attach`。 */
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
  SessionAgentControlDefault as RowEntry,
  SessionEditorDefault as RowEntry,
  RemoteHandlersDefault as RowEntry,
  SessionEditorEndpointDefault as RowEntry,
  // 对话管理页的动作面也走真 wire：L3 的批量删除 / 过滤 / 搜索都经它到真库。
  SessionAdminEndpointDefault as RowEntry,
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
  // 上面三行是 workspace 域的宿主行——跨工作区复制现在走编排层（`SessionWorkspaceCopy`：先 `SessionWorkspace`
  // 认目标与 attach，再让数据面 fork），端点只转发。所以这条链路在用例里也是真的。
  const workspaces = new FakeWorkspaceRegistry();
  const fiber = await mountOnto(ctx, {
    root,
    config: { type: "sqlite", path: dbPath },
    services: [{ provide: WorkspaceRegistry, useValue: workspaces }],
  });
  const workspaceRows = await mountRows(
    [
      WorkspaceBroadcaster as RowEntry,
      SessionWorkspaceHost as RowEntry,
      SessionWorkspaceCopyHost as RowEntry,
    ],
    { dataDir: root, ctx },
  );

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
  const editor = wired.get(SessionEditor) as SessionEditorDefault;
  const control = wired.get(SessionAgentControl);

  const persistence = fiber.persistence;
  return {
    ctx,
    app: wired.app,
    root,
    dbPath,
    persistence,
    handlers,
    editor,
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
