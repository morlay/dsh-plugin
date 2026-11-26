// sessions 行（浏览器侧）：**组合上游 `ClientSessions`**，与 `workspaces` 行组合 `ClientWorkspaceModel` 同构。
//
// 为什么不自己实现：上游 `ClientSessions` 已经在构造里接好了整套语义——
//   - `create` 成功后写**占位行**（`recordMutation({ kind: 'placeholder', … })`）；
//   - `retain` 按 source 计数，`retainInfo` 暴露 `retainedBy`；
//   - `manager.subscribe` → `projectList()` 把目录投影成 `list` 快照；
//   - dispose 时收敛 scope 与 manager 的静默期。
// 手写这套（本文件的历史）漏一条就是一类 bug，且只能靠"点某个按钮没反应"发现。
import { ClientSessions } from "@deepseek-ai/dsh-api-session-controller/src/client/sessions/service.ts";
import {
  inject,
  Injectable,
  kAdapted,
  kFace,
  kMounted,
  type Context,
  type OnDispose,
  type OnInit,
} from "@morlay/zephyr";
import { CommandRunner } from "@morlay/dsh-command/contract";
import { ClientConnection, Remote } from "@morlay/zephyr-app/client";
import {
  SessionController,
  type SessionCatalogState,
  type SessionRetainHandle,
} from "@morlay/dsh-conversation/contract";
import { sessionGroupName } from "@morlay/dsh-session/endpoint";
import { SessionEndpointClient } from "@morlay/dsh-session/ui";
import { LiveSessionRemotes } from "./remote-session.ts";
import { asUpstreamContext } from "./upstream-context.ts";

/**
 * `onInit` 之前的目录快照：空且 `pending`（"还没拉"与"真没有会话"要分得开）。
 *
 * 相位取**上游的** `SessionListPhase`：这里曾经映射成自造的 `'loading'`，那是契约手抄上游形状留下的
 * 第二种取值——同一个快照两种语义，读的人得先知道是"哪个契约的 phase"。
 */
const EMPTY_CATALOG_STATE: SessionCatalogState = {
  ids: [],
  byId: {},
  phase: "pending",
  projectionsBySession: {},
};

/**
 * `onInit` 之前的目录读面：空且 `pending`。
 *
 * 身份**模块级稳定**（`useSyncExternalStore` 的依赖要比得下去重），并且不缓存到实例上。
 */
const EMPTY_CATALOG: SessionController["list"] = {
  getSnapshot: () => EMPTY_CATALOG_STATE,
  subscribe: () => () => {},
};

/** 上游 `session/control` 的帧形状（本行只把它转交给 `ClientSessions.handleControlFrame`）。 */
type ControlFrame = Parameters<ClientSessions["handleControlFrame"]>[0];

@Injectable()
export class SessionControllerDefault extends SessionController implements OnInit, OnDispose {
  // 契约面由上游 `ClientSessions` 发布（服务名 `sessions`，与令牌名同一字符串）：本行**不再自己注册**，
  // 否则 `store.provide("sessions")` 与上游构造里那句 `reflect.provide("sessions", this)` 撞车
  // （`service "sessions" has been registered at <root>`）。装配器按 `kAdapted`/`kFace` 在 `onInit` 之后
  // 把上游实例采纳成这个令牌的值（`bootstrap.ts` 的 `bindFace`）。
  readonly [kAdapted] = true;

  /** 上游实例是否已经挂上（`bindFace` 用它区分「忘了 mount」与「上游本来就不发布」）。 */
  [kMounted] = false;

  /** 采纳进令牌表的契约面：`onInit` 里拿到上游 `ClientSessions` 之后填。 */
  [kFace]: unknown;

  private readonly remote = inject(Remote);

  /** `session` 组的客户端形态：一元方法与 `control` 流都走它（组名与帧形状的 home 在契约类上）。 */
  private readonly sessionEndpoint = inject(SessionEndpointClient);

  /** `commands.execute` 的真身：我们的命令执行器。 */
  /**
   * 命令执行器：**可选**——只测 `session` 面的装配（如 `sessions-create.spec`）可以不装它。
   * 上游 `commands.execute` 落到这里；没装时那一路报明确的"未挂载"而不是让整个行失败。
   */
  private readonly commandRunner = inject.optional(CommandRunner);

  /** 连接面：**可选**——只测数据面的装配没有它，按单代跑（上游流生命周期的重连因此不触发）。 */
  private readonly connection = inject.optional(ClientConnection);

  private inner: ClientSessions | undefined;

  onInit(ctx: Context): void {
    // 上游 `ClientSessions` 要一个真 cordis ctx 来挂 scope fiber（`createScope`）与收尾 effect；
    // 行 ctx 就是它。它自己那句 `reflect.provide("sessions", this)` 是这个名字的**唯一**所有者，
    // 本行只把接出来的那一份登记成契约面（见类头 `kAdapted`）。
    this.inner = new ClientSessions(
      asUpstreamContext(ctx),
      new LiveSessionRemotes(
        () => this.sessionEndpoint,
        () => {
          const runner = this.commandRunner;
          if (runner === undefined)
            throw new Error("[sessions] command-runner 未装配：commands.execute 不可用");
          return runner;
        },
        () => this.remote,
        () => this.connection,
      ),
    );
    // 契约面 = 上游那一份（装配器 `bindFace` 在 `onInit` 之后采进令牌表）。
    this[kMounted] = true;
    this[kFace] = this.inner;
    // **必须拉一次目录**：上游 `ClientSessions` 的构造只装 `list` 快照（`phase: 'pending'`），
    // 目录要 `refreshList()` 才有行；而 `retain(id)` 的 `resolveTarget` 会校验
    // `summaries` 里有没有这个 id（`sessions.retain: unknown session …`）。
    // 不拉的话：侧栏空、`retain` 全失败、主区永远停在 hero。
    //
    // **等 `session` 组挂上再拉**：`SessionEndpointClient.onInit` 是 async（`await this.remote.$mount(...)`），
    // 不等的话首次 `session/list` 打在「组还没挂载」上——请求根本发不出去，症状是「首次打开会话列表是空的」，
    // 而它一直被当成「还没加载」。`openControl()` 用的就是同一条等待。
    const first = this.inner;
    void (async (): Promise<void> => {
      await this.remote.whenNamespace(sessionGroupName());
      // 等挂载期间可能已经卸载（`dispose()` 把 `inner` 清了）：那一份不必再拉。
      if (this.inner !== first) return;
      await first.refresh();
    })().catch((error: unknown) => {
      // 宿主没挂 「会话组」 时目录就是空的，保持空态即可，不炸装配。
      console.warn("[sessions] 首次拉取目录失败：%s", String(error));
    });
    // 宿主推的变化要喂给 `ClientSessions` 的 handle*：它自己只在构造里订阅了 manager 的投影，
    // 不接这条线的话侧栏不会跟着 added/removed/status 更新（列表停在首帧）。
    const sessions = this.inner;
    const offs = [
      this.remote.$on(
        "api-session/added",
        (summary: Parameters<ClientSessions["handleSessionAdded"]>[0]) => {
          sessions.handleSessionAdded(summary);
        },
      ),
      this.remote.$on(
        "api-session/removed",
        (id: Parameters<ClientSessions["handleSessionRemoved"]>[0]) => {
          sessions.handleSessionRemoved(id);
        },
      ),
      this.remote.$on(
        "api-session/status",
        (
          id: Parameters<ClientSessions["handleSessionStatus"]>[0],
          running: Parameters<ClientSessions["handleSessionStatus"]>[1],
        ) => {
          sessions.handleSessionStatus(id, running);
        },
      ),
    ];
    // 会话内的事件帧交给 `ClientSessions.handleControlFrame`（它管会话的生命周期面）。
    // **与同域的 `ProjectionsDefault` 那条流并存**：它的 `open()` 只把帧折进**它自己**的投影 store，
    // 而 `binding().session.projections`（模型选择、权限 chip 读的都是它）只吃这一条线。
    //
    // 换代必须**重开**：连接一换，旧 socket 上的流就断了，而这条流之后没有别的时机再开
    // （`Projections` 那边也是这么做的）。不重开的症状：界面上所有"宿主算出来的值"冻在旧值，
    // 刷新（= 新装配）才好——模型选择切了没反应就是这个形态。
    this.stopGeneration = this.connection?.generation.subscribe(() => {
      // **先**作废旧代，**再**重开流——顺序照上游 `apply` 的 `connected()`
      // （`vendor/.../api/session-controller/src/client/index.ts`：第一句就是 `sessions.handleConnected()`，
      // 然后才 `control.restart()`）。反过来的话，新代的基线与旧代的值会先在同一个 store 里相遇：
      // 上游 `ProjectionValueStore` 是**高 seq 胜**，旧代留下的更高水位会把新代基线挡掉（`seed` 不覆盖）。
      //
      // 这一句我们以前整条漏了：`handleConnected()` 做三件事（清投影 store / 重拉目录 / 重拉寻址父会话的投影），
      // 一件都不做时症状是「重连之后目录项与投影都冻在旧代，刷新才好」。
      sessions.handleConnected();
      this.openControl();
    });
    this.openControl();
    ctx.effect(() => () => {
      this.stopControl();
      this.stopGeneration?.();
      this.stopGeneration = undefined;
      for (const off of offs) off();
    });
  }

  onDispose(): void {
    // `ClientSessions` 自己在 `rootCtx.effect` 里做了 dispose（含 manager 的静默期），这里只清引用。
    this.stopControl();
    this.stopGeneration?.();
    this.stopGeneration = undefined;
    this.inner = undefined;
  }

  /** 停掉当前这条 `session/control` 流（换代重开与卸载共用）。 */
  private stopControl(): void {
    this.stopStream?.();
    this.stopStream = undefined;
  }

  /** 连接代订阅的退订函数。 */
  private stopGeneration: (() => void) | undefined;

  /** 当前这条 `session/control` 流的停止函数。 */
  private stopStream: (() => void) | undefined;

  /**
   * 开一条 `session/control` 流（幂等：先停旧的）。
   *
   * 等的是**这个 namespace**（不是"第一次 `$mount`"）：组是各行分别挂的，
   * 先挂上的那个与 `session` 组无关；按名字等才不受装配顺序影响。
   */
  private openControl(): void {
    this.stopControl();
    const sessions = this.inner;
    if (sessions === undefined) return;
    const controller = new AbortController();
    this.stopStream = () => {
      controller.abort();
    };
    void (async (): Promise<void> => {
      try {
        await this.remote.whenNamespace(sessionGroupName());
        if (controller.signal.aborted) return;
        // 契约面把帧声明成裸 `sessionId` + 不透明值（跨端值不引宿主包）；上游 `handleControlFrame`
        // 要的是 branded 的同一份帧——同一条 wire 的两种声明，这里按上游那一份转一次。
        const frames = this.sessionEndpoint.control(
          controller.signal,
        ) as AsyncIterable<ControlFrame>;
        for await (const frame of frames) {
          sessions.handleControlFrame(frame);
        }
      } catch (error) {
        if (!controller.signal.aborted)
          console.warn("[sessions] session/control 流结束：%s", String(error));
      }
    })();
  }

  /** 上游实例；`onInit` 之前访问是装配错误，直接说清楚。 */
  private get sessions(): ClientSessions {
    if (this.inner === undefined) throw new Error("[sessions] 行还没 onInit：装配顺序错了");
    return this.inner;
  }

  /**
   * 目录读面：**上游那份** `ObservableSnapshot<SessionListState>`，原样交出。
   *
   * 不重映射相位、不重打字行：那是契约手抄上游形状的年代留下的第二层（`pending` → `loading`、
   * 行 `unknown`），而快照本来就是上游 `ClientSessions.list` 造的——转一层只会多出一份要同步的形状。
   * 上游 store 的身份自身稳定（`useSyncExternalStore` 的依赖比得下去重），所以这里也不需要缓存包装。
   */
  get list(): SessionController["list"] {
    // 装配期就可能被别的行的订阅读到（上游 `ui-session-status` 在 status 快照变化时读 `sessions.list`）：
    // 那时本行还没 `onInit`，上游 `ClientSessions` 不存在。给「空且 pending」的读面而不是抛——
    // 抛出去只会被第三方 store 的订阅器吞成一条 `subscriber failed`，读的人还是什么都没拿到。
    return this.inner === undefined ? EMPTY_CATALOG : this.inner.list;
  }

  get searchResultLimit(): SessionController["searchResultLimit"] {
    return this.sessions.searchResultLimit;
  }

  create(
    opts?: Parameters<SessionController["create"]>[0],
  ): ReturnType<SessionController["create"]> {
    return this.sessions.create(opts);
  }

  fork(opts: Parameters<SessionController["fork"]>[0]): ReturnType<SessionController["fork"]> {
    return this.sessions.fork(opts);
  }

  search(
    ...args: Parameters<SessionController["search"]>
  ): ReturnType<SessionController["search"]> {
    return this.sessions.search(...args);
  }

  refresh(): ReturnType<SessionController["refresh"]> {
    return this.sessions.refresh();
  }

  refreshProjections(
    sessionId: Parameters<SessionController["refreshProjections"]>[0],
  ): ReturnType<SessionController["refreshProjections"]> {
    return this.sessions.refreshProjections(sessionId);
  }

  subagentAddress(
    sessionId: Parameters<SessionController["subagentAddress"]>[0],
  ): ReturnType<SessionController["subagentAddress"]> {
    return this.sessions.subagentAddress(sessionId);
  }

  scopeOf(
    ctx: Parameters<SessionController["scopeOf"]>[0],
  ): ReturnType<SessionController["scopeOf"]> {
    // 入参已经是上游要的 cordis `Context`：契约照上游声明，边界转换只剩 `onInit` 那一处（行 ctx 是本仓的）。
    return this.sessions.scopeOf(ctx);
  }

  scope(id: Parameters<SessionController["scope"]>[0]): ReturnType<SessionController["scope"]> {
    // **不换对象**：`sessionOf` 靠 ctx 上的标签反查会话，包一层就断链；类型也已经是上游 `AgentContext`。
    return this.sessions.scope(id);
  }

  sessionOf(
    ctx: Parameters<SessionController["sessionOf"]>[0],
  ): ReturnType<SessionController["sessionOf"]> {
    return this.sessions.sessionOf(ctx);
  }

  get(id: string): ReturnType<SessionController["get"]> {
    return this.sessions.binding(id as Parameters<ClientSessions["binding"]>[0]);
  }

  binding(id: string): ReturnType<SessionController["binding"]> {
    return this.sessions.binding(id as Parameters<ClientSessions["binding"]>[0]);
  }

  retainInfo(id: string): ReturnType<SessionController["retainInfo"]> {
    return this.sessions.retainInfo(id as Parameters<ClientSessions["retainInfo"]>[0]);
  }

  retain(
    target: Parameters<SessionController["retain"]>[0],
    options: Parameters<SessionController["retain"]>[1],
  ): ReturnType<SessionController["retain"]> {
    // **原样交上游那份引用**：包一层会让上游的 `using` / `[Symbol.dispose]` 语义落空（包装对象不是 Disposable）。
    return this.sessions.retain(target, options);
  }

  using<T>(
    target: Parameters<SessionController["using"]>[0],
    options: Parameters<SessionController["using"]>[1],
    operation: (reference: SessionRetainHandle) => T | Promise<T>,
  ): Promise<T> {
    return this.sessions.using(target, options, operation);
  }
}
