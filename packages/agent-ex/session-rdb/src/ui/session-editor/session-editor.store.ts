// 会话编辑的浏览器半状态：按会话懒建一个控制器，界面只拿它的那几个动作。
//
// 动作 = 一次派生 + N 次重放 + 一次归档，全走上游四个 remote（`session/create` · `fork` · `prompt` ·
// `workspace/archiveSession`）；后端的 `sessionEditor/*` 中间层不再参与（锚点换算本来就只有前端知道）。
// 成功后把焦点切到派生出来的子会话（`openSession`，不整页重载）；会话列表由宿主的事件流收敛。
// 撤回的草稿先写到**子会话**的草稿位、再切：切会话是导航触发点，回填必须在它之前。
import { inject, Injectable, Logger } from "@morlay/zephyr";
import { SessionController, UiWorkspace } from "@morlay/dsh-conversation/contract";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { Locale, Remote } from "@morlay/zephyr-app/client";
import { remoteNamespaceOf } from "@morlay/zephyr-app/client/remote";
import type { PromptContentPart } from "@morlay/dsh-session/endpoint";
import {
  deriveAndReplay,
  type DeriveDeps,
  type DerivedSession,
  type MessageContentBlock,
} from "./session-editor.derive.ts";
import type { SessionEditorFace } from "./session-editor.face.ts";
import { NS, type SessionEditorTranslate } from "./locales.ts";

// 字典面按结构使用（字典名只在本包注册）。
interface Dictionaries {
  bind(ns: string): SessionEditorTranslate;
}

/**
 * 上游 `conversation` 域的持久草稿键前缀（`ui-conversation/src/client/stores.ts` 的
 * `CONVERSATION_STORE_KEY`）：按 `<前缀>.<sessionId>` 一格，`readConversationDraft` 读的就是它。
 * 上游没导出这个常量与它的写入口，所以这里只**认这一个键**、只写 `draft` 字段。
 */
const CONVERSATION_STORE = "dsh.conversation";

/**
 * 从会话作用域按名字读一个服务。
 *
 * `ctx.sessions.scope(id)` 的类型是上游 `AgentContext`（cordis 那份面），声明里没有 `get`——`get(name)` 是
 * 本仓 `zephyr` 给 cordis `Context` 补的口径（`packages/zephyr/zephyr/src/injection.ts`），运行期那个 ctx
 * 上有（它就是 `ClientSessions` 造的真 ctx）。这里按同一个口径收窄一次，与 `compat/from-cordis` 的读法一致。
 * @param scope - 会话作用域（上游 `AgentContext`）。
 * @param name - 服务名（如 `conversation`）。
 * @returns 该服务；没有这个口径或服务未就绪时 `undefined`。
 */
function serviceOf(scope: object, name: string): unknown {
  const get = Reflect.get(scope, "get") as ((key: string) => unknown) | undefined;
  return get?.call(scope, name);
}

/**
 * 锚点：该轮 `turn/start` 之前的那一条 seq（上游 `fork` 的 `atSeq` 是**含**切点）。
 *
 * `undefined` 在这里是【我们的空前缀 -> 走 `create`】，
 * 不是上游 `fork(undefined)` 的「最新完成回合前缀」—— 这个偏移是有意的（否则「编辑第一条」没法表达）。
 * 用 `turnStartSeq - 1` 而不是 `eventSeq - 1`：后者等于 `turn/start` 自己，会让子会话里留下一条孤立的
 * `turn/start`（该轮的 user 被撤掉了）；`turnStartSeq - 1` 落在上一轮的 `turn/end` 上。
 * @param turnStartSeq - 该轮 `turn/start` 的 seq。
 * @returns `fork` 的切点；首轮（`turn/start` 就是 seq 0）给 `undefined`。
 */
function anchorOf(turnStartSeq: number): number | undefined {
  return turnStartSeq === 0 ? undefined : turnStartSeq - 1;
}

/**
 * 上游组方法的应答：`RemoteResult`（`{ ok, value }`）取 `value`，失败抛。
 * @param result - 上游方法的原样返回值。
 * @param what - 端点名（报错文案用）。
 * @returns 应答里的值。
 * @throws 上游回了失败，或应答里没有值。
 */
function valueOf<T>(result: unknown, what: string): T {
  const outcome = result as
    | { readonly ok?: boolean; readonly value?: T; readonly error?: { readonly message?: string } }
    | undefined;
  if (outcome === undefined) throw new Error(`${what}：没有应答`);
  if (outcome.ok === false) throw new Error(outcome.error?.message ?? `${what} 失败`);
  if (outcome.value === undefined) throw new Error(`${what}：没有返回值`);
  return outcome.value;
}

@Injectable()
export class SessionEditorStore {
  private readonly sessions = inject(SessionController);

  /** 会话导航（`uiWorkspace.openSession`）：派生出来的子会话要成为用户的当前会话。 */
  private readonly workspace = inject(UiWorkspace);

  /** 上游 `remote`：派生三跳都走它的 namespace 面（`session` / `workspace`）。 */
  private readonly remote = inject(Remote);

  private readonly logger = inject(Logger);

  private readonly locale = inject(Locale) as unknown as Dictionaries;

  private readonly controllers = new Map<string, SessionEditorController>();

  faceOf(sessionId: string): SessionEditorFace {
    let controller = this.controllers.get(sessionId);
    if (controller === undefined) {
      controller = this.newController(sessionId);
      this.controllers.set(sessionId, controller);
    }
    return controller.face;
  }

  private newController(sessionId: string): SessionEditorController {
    return new SessionEditorController(
      this.sessions,
      this.workspace,
      this.remote,
      this.logger,
      this.locale.bind(NS),
      SessionId(sessionId),
    );
  }
}

class SessionEditorController {
  readonly face: SessionEditorFace;

  private pending = false;

  constructor(
    private readonly sessions: SessionController,
    /** 派生成功后切到子会话：动作的落点在**新**会话，不是被派生的那个。 */
    private readonly workspace: UiWorkspace,
    private readonly remote: Remote,
    private readonly logger: Logger,
    private readonly t: SessionEditorTranslate,
    private readonly sessionId: SessionId,
  ) {
    this.face = {
      // 重试 = 从该轮的 `turn/start` 之前派生 + 重放这条输入：父会话一条不动（不截断、不重写）。
      retry: (turnStartSeq, replay) =>
        this.deriveApplied({ atSeq: anchorOf(turnStartSeq), replay: [replay] }),
      // 撤回 = 派生 + 把原文放回输入框（**不重放**：重放了就等于「改了没生效 + 多一条」）。
      recall: (texts, turnStartSeq) => this.recallAndEdit(texts, turnStartSeq),
      // 分叉：单跳（分叉不重放、不归档），直接调上游 `session/fork`。
      fork: (atSeq) =>
        this.applied(async () => {
          const forked = valueOf<{ readonly sessionId?: unknown }>(
            await this.sessionFace().fork({ sessionId: this.sessionId, atSeq }),
            "session/fork",
          );
          this.focus(String(forked.sessionId));
          return forked;
        }),
      editorT: this.t,
    };
  }

  /**
   * `remote.session` 那一面（上游 controller）：派生三跳里的 `create` / `fork` / `prompt` 都在它上面。
   *
   * 缺了**不静默**：面没挂上就抛在调用处（`SessionEditorEndpointClient` 之外，那一面由
   * `SessionEndpointClient` 的 `$mount` 发布）。
   * @returns 上游 `session` namespace 的调用面。
   */
  private sessionFace(): {
    create(request: Record<string, never>): Promise<unknown>;
    fork(request: { readonly sessionId: SessionId; readonly atSeq?: number }): Promise<unknown>;
    prompt(request: {
      readonly requestId: string;
      readonly sessionId: SessionId;
      readonly mode: "queue";
      readonly content: readonly PromptContentPart[];
    }): Promise<unknown>;
  } {
    const face = remoteNamespaceOf(this.remote, "session") as
      | {
          create(request: Record<string, never>): Promise<unknown>;
          fork(request: { readonly sessionId: SessionId; readonly atSeq?: number }): Promise<unknown>;
          prompt(request: {
            readonly requestId: string;
            readonly sessionId: SessionId;
            readonly mode: "queue";
            readonly content: readonly PromptContentPart[];
          }): Promise<unknown>;
        }
      | undefined;
    if (face === undefined) {
      throw new Error("remote.session 还没有挂载：装配里要装 `SessionEndpointClient`（它 $mount 上游那份）");
    }
    return face;
  }

  /**
   * `remote.workspace` 那一面（上游 controller）：归档只有这一跳。
   *
   * 同样不静默：没挂上就抛在调用处，由 `deriveAndReplay` 折成 `parentArchiveFailed`（部分成功，不回滚）。
   * @returns 上游 `workspace` namespace 的调用面。
   */
  private workspaceFace(): {
    archiveSession(request: { readonly sessionId: SessionId }): Promise<unknown>;
  } {
    const face = remoteNamespaceOf(this.remote, "workspace") as
      | { archiveSession(request: { readonly sessionId: SessionId }): Promise<unknown> }
      | undefined;
    if (face === undefined) {
      throw new Error("remote.workspace 还没有挂载：装配里要装 `WorkspaceEndpointClient`（它 $mount 上游那份）");
    }
    return face;
  }

  /**
   * 派生四件 + 一个 id 铸造器（一次绑好，四个动作共用同一个口径）。
   *
   * 面在**调用时**取（`remoteNamespaceOf` 是 Reflect 读）：缺面时抛出点就落在这个动作上，不漂到别的动作。
   * @returns `deriveAndReplay` 的依赖。
   */
  private deriveDeps(): DeriveDeps {
    return {
      create: async (request) =>
        valueOf(await this.sessionFace().create(request), "session/create"),
      fork: async (request) =>
        valueOf(
          await this.sessionFace().fork({
            sessionId: SessionId(request.sessionId),
            atSeq: request.atSeq,
          }),
          "session/fork",
        ),
      prompt: async (request) =>
        valueOf(
          await this.sessionFace().prompt({ ...request, sessionId: SessionId(request.sessionId) }),
          "session/prompt",
        ),
      archive: async (request) =>
        valueOf(
          await this.workspaceFace().archiveSession({ sessionId: SessionId(request.sessionId) }),
          "workspace/archiveSession",
        ),
      // 每条 prompt 的去重键**各铸一个**：重复会让第二条被上游当成同一条拒掉。
      mintRequestId: () => crypto.randomUUID(),
    };
  }

  /**
   * 一次派生 + 重放 + 归档。
   * @param plan - 切点与要重放的用户内容。
   * @returns 是否已生效（归档失败仍是生效）。
   */
  private async deriveApplied(plan: {
    readonly atSeq: number | undefined;
    readonly replay: readonly (readonly MessageContentBlock[])[];
  }): Promise<boolean> {
    const derived = await this.mutate(async () =>
      await deriveAndReplay(this.deriveDeps(), {
        sourceId: String(this.sessionId),
        atSeq: plan.atSeq,
        replay: plan.replay,
      }),
    );
    if (derived === undefined) return false;
    this.reportPartial(derived);
    this.focus(derived.sessionId);
    return true;
  }

  /**
   * 撤回：派生 + 把原文放回**子会话**的输入框。
   *
   * 顺序是判据的一部分：回填必须落在 `focus` **之前**（切会话是导航触发点，而 `openSession` 是
   * 同步签名、异步生效 —— 先切再回填的话，那一刻拿不到子会话的面，草稿就丢了）。
   * @param texts - 这条消息的全部文本块。
   * @param turnStartSeq - 该轮 `turn/start` 的 seq。
   * @returns 是否已生效。
   */
  private async recallAndEdit(
    texts: readonly string[],
    turnStartSeq: number,
  ): Promise<boolean> {
    const draft = texts.join("\n\n");
    const derived = await this.mutate(
      async () =>
        await deriveAndReplay(this.deriveDeps(), {
          sourceId: String(this.sessionId),
          atSeq: anchorOf(turnStartSeq),
          // **空重放**：原文只回到输入框。重放它会让子会话里变成「原文 + 改后」两条 ——
          // 那正是「改了没生效、还多了一条」。
          replay: [],
        }),
    );
    if (derived === undefined) return false;
    this.reportPartial(derived);
    // 落点是**子会话**：先把草稿写到它的草稿位，再切过去。
    this.setComposerDraft(derived.sessionId, draft);
    this.focus(derived.sessionId);
    return true;
  }

  /**
   * 部分成功只报不滚：子会话已经派生好了，报成整体失败会让用户重做一遍（多出孤儿会话）。
   * @param derived - 派生结果。
   */
  private reportPartial(derived: DerivedSession): void {
    if (derived.parentArchiveFailed !== true) return;
    this.logger.warn("新会话已派生，但源会话没能归档（列表里它还在）：%s", String(this.sessionId));
  }

  // 门控：一次动作在途时不接受第二次（撤回会换掉会话，重试会派生新会话，都不能发两次）。
  private async applied<T>(run: () => Promise<T>): Promise<boolean> {
    return (await this.mutate(run)) !== undefined;
  }

  /**
   * 跑一次动作：在途门控 + 失败吞成 `false`（唯一出口）。
   *
   * 生效后的本地副作用**不在这里**：它要的是动作自己的结果（派生出来的子会话 id），
   * 而 `mutate` 只知道被派生的那个会话 —— 那正是「回填到父会话」的来源。
   * @param run - 动作本身（返回它自己的结果，原样透传给调用方）。
   * @returns 动作的结果；在途或被吞掉的失败给 `undefined`。
   */
  private async mutate<T>(run: () => Promise<T>): Promise<T | undefined> {
    if (this.pending) return undefined;
    this.pending = true;
    try {
      return await run();
    } catch (error: unknown) {
      this.logger.warn("会话编辑失败：%o", error);
      return undefined;
    } finally {
      this.pending = false;
    }
  }

  /**
   * 切到派生出来的子会话：动作的落点在**新**会话（上游 `onBranch` 之后也是这么做的）。
   * @param sessionId - `deriveAndReplay` / `fork` 带出的子会话 id。
   */
  private focus(sessionId: string): void {
    this.workspace.openSession(SessionId(sessionId) as never);
  }

  /**
   * 把草稿写到**目标会话**的草稿位（撤回的落点是派生出来的子会话，不是被派生的那个）。
   *
   * 判据只有一条：目标会话现在**能不能解析**（`sessions.scope`）。
   * - 能：写它的输入面，composer 在就立刻可见；
   * - 不能（刚派生的子会话还没被客户端 retain）：写它的**持久草稿位**，导航把它打开时上游自己读回。
   *
   * 两条都不「拿不到就跳过」—— 静默跳过正是「切过去输入框是空的」那个 bug。
   * @param sessionId - 目标会话（`deriveAndReplay` 带出的子会话 id）。
   * @param text - 要回填的草稿。
   */
  private setComposerDraft(sessionId: string, text: string): void {
    const scoped = this.sessions.scope(SessionId(sessionId));
    if (scoped === undefined) {
      this.persistDraft(sessionId, text);
      return;
    }
    const conversation = serviceOf(scoped, "conversation") as
      | { input?: { for(scope: unknown): { setDraft(draft: string): void } } }
      | undefined;
    const input = conversation?.input?.for(scoped);
    if (input === undefined) {
      // 作用域在、输入面没挂上：与「解析不到」同一份交接（不是丢掉）。
      this.persistDraft(sessionId, text);
      return;
    }
    input.setDraft(text);
  }

  /**
   * 交给目标会话的**持久草稿位**：上游 `dsh.conversation.<sessionId>`（`readConversationDraft` 的读法），
   * 按会话 id 存、跨一次导航存活 —— 上游 `shellFor` 建壳时按 id 读回（`input/hub.ts`）。
   *
   * 这不是「待办标记」：没有谁欠着清它。子会话的 composer 起来之后自己把它读成当前草稿，
   * 之后由它自己的持久化写回（`bindDraftPersistence`）。
   * @param sessionId - 目标会话。
   * @param text - 要交接的草稿。
   */
  private persistDraft(sessionId: string, text: string): void {
    // 非浏览器装配（node 侧）没有持久草稿位：没有可交接的下一跳。
    if (typeof localStorage === "undefined") return;
    const key = `${CONVERSATION_STORE}.${sessionId}`;
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      // 同一格里还存着视图选择（`view` / `viewRequest`）：只换 `draft`，别把别的字段冲掉。
      // 没有旧值时给上游 `init()` 那份形状（`view` / `viewRequest` 是 `null` 而不是缺键）。
      const base = typeof stored === "object" && stored !== null ? stored : { view: null, viewRequest: null };
      localStorage.setItem(key, JSON.stringify({ ...base, draft: { text, references: [] } }));
    } catch (error: unknown) {
      this.logger.warn("草稿交接失败（子会话的持久草稿位写不进去）：%o", error);
    }
  }

}
