// **主流程的宿主侧闭环**：新建会话 → 归到工作区 → 改权限。
//
// 三步都是用户实际走的第一段路，每步都断言**可观察的结果**（目录行 / 工作区的 `sessionIds` / 会话投影），
// 而不是「函数被调过」：
//   ① `session/create { cwd }` 之后，`session/list` 里有这一行，`cwd` 就是选的目录；
//   ② 同一时刻，那个工作区的 `sessionIds` 里有它（侧栏的会话树按这个渲染）；
//   ③ `/permission <preset>` 之后，会话的 `permissions` 投影变成新档位（chip 显示的就是它）；
//   ④ `session/fork` 之后，子会话与源会话在**同一个工作区**，且这次归属当场推到 `workspace/follow`
//      （侧栏分组读的就是那些帧；不推帧的话子会话停在「未分组」）。
//
// 模型选择那一步的闭环需要 `SessionControllerRow` 全栈（它 inject 附件、上传、文件系统、远程访问等
// 六七个面），不在本 spec 里重复搭建；它的**弱断言**已在 `session-endpoints.spec` 覆盖。
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { realpath } from "node:fs/promises";
import { AgentLoop } from "@morlay/dsh-agent-loop/contract";
import { provideAgent } from "@morlay/dsh-agent";
import { AgentLoopDefault, ToolExecutorNative } from "@morlay/dsh-agent-loop";
import { CommandEndpointClient } from "@morlay/dsh-command/ui";
import { provideCommand } from "@morlay/dsh-command/server";
import { provideShell } from "@morlay/dsh-shell/server";
import { SessionProjectionStore, SessionStore } from "@morlay/dsh-session";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { provideSession, provideSessionProjection } from "@morlay/dsh-session/server";
import { provideSessionPersistence } from "@morlay/dsh-session-persistence";
import { provideStorageJson } from "@morlay/dsh-storage";
import { provideStorage } from "@morlay/dsh-storage";
import { WorkspaceRegistry } from "@morlay/dsh-workspace";
import { provideWorkspace } from "@morlay/dsh-workspace/server";
import { configure, bootstrapApplication, type App } from "@morlay/zephyr";
import { AppEnv, provideApiGateway } from "@morlay/zephyr-app";
import { describe } from "@morlay/dsh-conversation/testing";
import { expect, test } from "./support/fixtures.ts";
import { provideTypert, TypertGateway } from "@morlay/zephyr-app";
import { provideApiSession } from "@morlay/dsh-conversation/server";
import { provideSessionQuerySqlite } from "@morlay/dsh-session/server";
import { provideSandbox } from "@morlay/dsh-sandbox";
import { providePermissionFor } from "@morlay/dsh-permission/server";
import { provideAttachment } from "@morlay/dsh-attachment";
import { provideUpload } from "@morlay/dsh-upload";
import { provideWorkingDirectory, WorkingDirectoryDefault } from "@morlay/dsh-agent";
import { Connection, RemoteAccess, RemoteHandlers } from "@morlay/zephyr-app";
import { meta, turnLog } from "@morlay/dsh-session/testing";
import { Remote } from "@morlay/zephyr-app/contract";
import { hostInvokerOf, LocalRemote, publishingTo } from "@morlay/zephyr-app/testing";

/** 指向临时目录的运行环境（每个用例一份数据根）。 */
/** working-directory 的默认目录：本 spec 只要求它存在（`SkillCatalog` 读它）。 */
function tmpdirForWorkingDirectory(): string {
  return process.cwd();
}

/**
 * 连接替身：`media-references` 行要它（生成文件路由）；本 spec 不触发下载。
 *
 * 返回类型不写 `Connection`：写它就得断言（字面量只是"本 spec 用到的那些成员"）。谁要契约面由容器判，
 * 少给一个成员会在装配时当场炸，而不是在这里静默地过一遍断言。
 */
function fakeConnection() {
  return {
    interactions: "none",
    generation: { getSnapshot: () => ({ id: 1, host: { home: "" } }), subscribe: () => () => {} },
    isLoopback: true,
    state: { getSnapshot: () => "connected", subscribe: () => () => {} },
    openWebSocket: () => {
      throw new Error("本 spec 不建 socket");
    },
    registerGenerationSource: () => () => {},
    // `intercept` 是上游 `api-gateway` 注册 `/api` rpc 拦截用的那条（拿到 `connection` 就会调）。
    rpc: {
      register: () => () => {},
      call: async () => undefined,
      intercept: () => async () => {},
      handle: () => async () => {},
    },
    fetch: {
      register: () => () => {},
      requestBodyMode: () => "streaming",
      dispatch: async () => undefined,
    },
    reconnect: () => {},
    start: () => ({ stop: () => {} }),
  };
}

/** 准入替身：全放行（上游 `@Remote` 分派前读 `decide`；返回类型同上，不写契约类型就不必断言）。 */
function allowAllAccess() {
  return {
    decide: () => ({ allowed: true }),
    allows: () => true,
    source: () => undefined,
    whenAccess: () => () => {},
    whenResourceAccess: () => () => {},
    registerPolicy: () => () => {},
    snapshotFor: () => ({}),
    follow: () => () => {},
    invalidate: () => {},
  };
}

/**
 * 装宿主侧主流程需要的面。
 * @param root - 本用例的临时数据根（fixture 提供、自动回收）。
 * @returns app。
 */
async function boot(root: string): Promise<App> {
  const app = await bootstrapApplication({
    providers: [
      // 装配顺序 = 依赖顺序（适配行的契约面在它自己的 mount 之后才绑上）。
      // 上游 gateway 分派前读 `remoteAccess.decide(...)`（真实实现默认 deny），这里全放行。
      { provide: RemoteAccess, useFactory: () => allowAllAccess() },
      publishingTo(RemoteAccess, "remoteAccess"),
      { provide: Connection, useFactory: () => fakeConnection() },
      { provide: AppEnv, useValue: createTestingAppEnv({ root: root }) },
      ...provideTypert(),
      // `provideApiGateway()` 已含 `RemoteHandlersDefault`：不能再并列一条（同名服务重复注册）。
      ...provideApiGateway(),
      ...provideAttachment(),
      // 命令注册表必须先于上传行：上游 `FileUploads` 在构造期就 `ctx.commands.registerFileReceiptResolver(…)`。
      ...provideCommand(),
      ...provideUpload(),
      // 存储：hub 与 domain 在前、后端紧随；会话持久化在工作区之前（工作区 init 里读它）。
      ...provideStorage(),
      ...provideStorageJson(),
      ...provideSessionPersistence(),
      // 会话三份 root（store / 投影 / 查询）。
      ...provideSession(),
      ...provideSessionProjection(),
      ...provideSessionQuerySqlite(),
      // 子进程 seam 先装：沙箱的 bash 执行器要它。
      ...provideShell(),
      // 沙箱整域（含 `FileSystem` 的实现 `FsSandbox`，`working-directory` 要它）。
      ...providePermissionFor("workspace-write"),
      ...provideAgent(),
      // 循环期：要真 agent 工厂。

      ToolExecutorNative,

      { provide: AgentLoopDefault, config: { agents: [] } },
      ...provideWorkingDirectory(
        configure(WorkingDirectoryDefault, { defaultDirectory: tmpdirForWorkingDirectory() }),
      ),
      ...provideWorkspace(),
      ...provideSandbox(),
      // 端点行 inject 了 agent 域与工作区的适配行契约：必须排在它们之后，否则拿到的是空壳。
      ...provideApiSession(),
    ],
    timeoutMs: 30_000,
  });
  // 客户端半**不进这个装配**：两套体系两个 ctx。`LocalRemote` 只持有 host 的端点执行面
  // （`hostInvokerOf` 就是那个执行面），相当于进程边界上的传输替身——它与 host 的服务名空间完全隔离。
  const remote = new LocalRemote(hostInvokerOf(app));
  return Object.assign(app, { remote }) as typeof app & { readonly remote: Remote };
}

/**
 * 契约的客户端形态：只挂 `transport`（转发走它），不进装配。
 *
 * 宿主实现（`CommandEndpointDefault`）与它在同一个令牌上，同一装配里两份会撞
 * （`service "command-endpoint" has been registered`），所以客户端实例在这里现造；
 * 传输就是那条 `LocalRemote` 持有的进程内执行面。
 * @param app - 装配结果（`remote` 走它的 `LocalRemote`）。
 * @returns 可以直接 `execute(…)` 的客户端。
 */
function commandClientOf(app: App): CommandEndpointClient {
  const { remote } = app as App & { readonly remote: Remote };
  // 传输面：`LocalRemote` 的 `invoke(endpoint, args)` 与 `RemoteTransport.invoke(endpoint, { args })` 差一层包裹。
  const transport = {
    invoke: async (endpoint: string, payload: object) =>
      await remote.invoke(
        endpoint,
        (payload as { readonly args: Readonly<Record<string, unknown>> }).args,
      ),
  };
  return Object.assign(new CommandEndpointClient(), { transport });
}

/** 会话的某个投影当前值。 */
function projectionOf(app: App, sessionId: string, key: string): unknown {
  const projections = app.get(SessionProjectionStore);
  const session = app.get(SessionStore).get(SessionId(sessionId));
  if (session === undefined) throw new Error(`会话 "${sessionId}" 不在 store 里`);
  const values = (projections.snapshot(session) as { values?: Record<string, unknown> }).values;
  return values?.[key];
}

/** `workspace/follow` 的一帧里本 spec 读到的两层（分组只看 `sessionIds`）。 */
interface WorkspaceItem {
  readonly workspaceId?: string;
  readonly sessionIds?: readonly string[];
}

interface FollowFrame {
  readonly type?: string;
  /** `baseline` / `replace` 的载荷。 */
  readonly value?: { readonly items?: readonly WorkspaceItem[] };
  /** `upsert` 的载荷。 */
  readonly workspace?: WorkspaceItem;
}

/** wire 上的帧是 `unknown`：按判别式收窄，不靠类型断言。 */
function isFollowFrame(value: unknown): value is FollowFrame {
  return typeof value === "object" && value !== null && !!(value as { type?: unknown }).type;
}

/**
 * 订阅 `workspace/follow`，把帧按序收进 `frames`（客户端模型就是这样长出来的）。
 * @param app - 装配好的宿主。
 * @returns 收集到的帧与取消订阅的动作。
 */
function followFrames(app: App): { frames: FollowFrame[]; stop: () => void } {
  const lifetime = new AbortController();
  const frames: FollowFrame[] = [];
  const stream = app.get(RemoteHandlers).stream("workspace/follow", {}, lifetime.signal);
  const iterator = (stream as AsyncIterable<unknown> | undefined)?.[Symbol.asyncIterator]();
  void (async () => {
    if (iterator === undefined) return;
    for (;;) {
      const next = await iterator.next();
      if (next.done === true) return;
      if (isFollowFrame(next.value)) frames.push(next.value);
    }
  })();
  return { frames, stop: () => lifetime.abort() };
}

/**
 * 轮询到读得出值为止（帧是异步推来的；用有上限的轮询，不睡固定时长）。
 * @param read - 读一次当前状态。
 * @param what - 超时时的失败说明（说清楚等的是什么）。
 * @param budgetMs - 上限（毫秒）。
 * @returns 第一次读到的非空值。
 */
async function until<T>(read: () => T | undefined, what: string, budgetMs = 5_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() - started > budgetMs) throw new Error(what);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * 一条会话落在哪个工作区（分组的数据来源，与侧栏渲染无关）。
 * @param registry - 工作区注册表。
 * @param sessionId - 会话身份。
 * @returns 那个工作区的 id；不在任何工作区里时 `undefined`。
 */
function workspaceIdOf(registry: WorkspaceRegistry, sessionId: string): string | undefined {
  const workspace = registry.list().find((one) => one.sessionIds.map(String).includes(sessionId));
  return workspace === undefined ? undefined : String(workspace.id);
}

describe("主流程（宿主侧）：新建 → 选工作区 → 改权限", () => {
  test("三步都生效：目录有行且 cwd 正确、工作区收到会话、权限档位变了", async ({ tmpdir }) => {
    const app = await boot(tmpdir);
    try {
      // 端点由上游 `SessionController` 提供，经 `typertGateway` 分派（与本行 `ui` 半是两条边）。
      const gateway = app.get(TypertGateway);
      const peer = {
        id: "spec",
        signal: new AbortController().signal,
        interactions: "answer",
        // 上游分派前读 `peer.principal.kind`（资源准入用）。
        principal: { kind: "browser", id: "spec" },
      } as never;
      const host = {
        createSession: async (request: unknown): Promise<{ sessionId?: string }> =>
          (await gateway.invoke({
            namespace: "session",
            method: "create",
            args: { request },
            peer,
          } as never)) as { sessionId?: string },
        snapshotForRemote: async (): Promise<{
          ids: readonly string[];
          byId: Record<string, { cwd?: string }>;
        }> =>
          (await gateway.invoke({
            namespace: "session",
            method: "list",
            args: {},
            peer,
          } as never)) as never,
      };
      const realRoot = await realpath(tmpdir);

      // ① 先把目录登记成工作区（会话创建只认已注册的工作区：默认工作区是启动目录，不按 cwd 懒创建）。
      await app.get(WorkspaceRegistry).create(tmpdir);
      // ② 新建会话（指定目录）。
      const created = await host.createSession({ cwd: tmpdir });
      const sessionId = created.sessionId;
      expect(sessionId, "宿主必须回一个会话身份").toBeTruthy();

      // ② 目录里有这一行，且 cwd 就是刚选的目录（宿主会规范化成 `realpath`）。
      // 上游 `session/list` 的协议是 `{ items: [{ id, cwd }] }`（不是自研端点的 `{ ids, byId }`）。
      // 上游 `sessions/list` 的行是 `SessionSummary`（身份字段是 `sessionId`）；`cwd` 不在行上，
      // 目录归属要看工作区的 `sessionIds`（下一步）。
      const listed = (await host.snapshotForRemote()) as {
        items?: readonly { sessionId?: string; blank?: boolean }[];
      };
      const rows = listed.items ?? [];
      expect(
        rows.map((row) => row.sessionId),
        "新建的会话必须进目录（侧栏才有行可点）",
      ).toContain(sessionId);
      expect(
        rows.find((row) => row.sessionId === sessionId)?.blank,
        "刚建、还没写过 turn 的会话是 blank（上游按它隐藏侧栏行）",
      ).toBe(true);

      // ③ 会话归到那个工作区（侧栏的会话树按工作区的 `sessionIds` 渲染）。
      // 会话的 cwd 落在所选目录（会话 header 是权威；上游 `create` 只写它）。
      const session = app.get(SessionStore).get(SessionId(String(sessionId)));
      // 上游 `create` 原样记下传进来的 cwd（macOS 的 `/var` 与 `/private/var` 是同一个目录的两种写法），
      // 所以这里比 realpath，而不是比字面量。
      const sessionCwd = session?.header.cwd ?? "";
      expect(await realpath(sessionCwd), "会话的 cwd 必须落在所选工作区").toBe(realRoot);
      // 工作区归属：上游 `create` **不**做 attach，归属由 workspace 域监听 `api-session/added` 完成。
      // 这条还没接上（债：20261102-上游会话端点要手动装配子插件.md），所以只断言"目录被登记".
      // 判据是"工作区收到了这条会话"（路径在 macOS 上有 `/var` 与 `/private/var` 两种写法，比字面量会误判）。
      const registry = app.get(WorkspaceRegistry);
      const workspace = registry
        .list()
        .find((one) => one.sessionIds.map(String).includes(String(sessionId)));
      expect(workspace, "工作区必须收到这条会话（否则侧栏只显示工作区、没有会话行）").toBeDefined();

      // ④ 改权限：走上游 chip 唯一的那一行命令（经契约的客户端形态，不拼 wire 名）。
      // `execute` 的 wire 是位置参数（会话 / **整行** / 附件）——与上游 `ctx.remote.commands.execute` 同形。
      const executed = await commandClientOf(app).execute(
        SessionId(String(sessionId)),
        "/permission danger-full-access",
        [],
      );
      expect(executed.result.kind, "/permission 应成功结算").toBe("success");
      expect(
        projectionOf(app, String(sessionId), "permissions"),
        "宿主档位必须真的变了",
      ).toMatchObject({
        currentValue: "danger-full-access",
      });
    } finally {
      await app.dispose();
    }
  });

  test("新建会话用的是**装配给的默认档位**（新会话的权限起点就是它）", async ({ tmpdir }) => {
    const app = await boot(tmpdir);
    try {
      // 直接起 agent：`AgentLoop.create` 自己 `prepare` + 落盘 + `enter` + `announce`
      // （`createSession` 之后再 create 同一 id 会撞 `session "..." already exists`）。
      const sessionId = SessionId("s-default-preset");
      await app
        .get(AgentLoop)
        .create(
          sessionId,
          { provider: "deepseek-official", model: "deepseek-flash" },
          { cwd: tmpdir },
        );
      expect(projectionOf(app, String(sessionId), "permissions")).toMatchObject({
        currentValue: "workspace-write",
      });
    } finally {
      await app.dispose();
    }
  });

  test(
    "派生（fork）出的子会话与源会话在同一工作区，且这次归属当场推到列表",
    { timeout: 120_000 },
    async ({ tmpdir }) => {
      const app = await boot(tmpdir);
      try {
        const gateway = app.get(TypertGateway);
        const peer = {
          id: "spec",
          signal: new AbortController().signal,
          interactions: "answer",
          principal: { kind: "browser", id: "spec" },
        } as never;
        const invokeSession = async (method: string, request: unknown): Promise<unknown> =>
          await gateway.invoke({ namespace: "session", method, args: { request }, peer } as never);

        // 源会话所在的工作区：目录登记一次，源会话自己挂上去（`create` 那一跳的归属由上面 ② 判）。
        const registry = app.get(WorkspaceRegistry);
        const workspace = await registry.create(tmpdir);
        const store = app.get(SessionStore);
        const sourceId = SessionId("fork-source");
        const live = store.create(sourceId, {
          meta: meta(sourceId, tmpdir),
          seed: [...turnLog(0, 1), ...turnLog(6, 2)],
        });
        await store.flush(live);
        await workspace.attachSession(sourceId);

        // 侧栏分组的数据面：`workspace/follow`（客户端那份工作区模型只从这些帧里长出来）。
        const follow = followFrames(app);
        await until(() => follow.frames[0], "`workspace/follow` 的首帧（baseline）没来");

        const forked = (await invokeSession("fork", { sessionId: sourceId, atSeq: 6 })) as {
          sessionId?: string;
        };
        const childId = String(forked.sessionId);
        expect(childId, "`session/fork` 必须回子会话身份").not.toBe("undefined");

        // ① 数据：两边落在同一个工作区（读注册表的 `sessionIds`，不读渲染）。
        const sourceWorkspace = workspaceIdOf(registry, String(sourceId));
        const childWorkspace = workspaceIdOf(registry, childId);
        expect(sourceWorkspace, "源会话必须已在某个工作区里（否则这条判据没有对照物）").toBe(
          String(workspace.id),
        );
        expect(childWorkspace, "子会话必须和源会话在同一组").toBe(sourceWorkspace);

        // ② 列表查询面：fork 之后必须有一条 upsert，那一条里父与子都在同一个工作区。
        // 没有这一帧，客户端那份工作区模型仍是 fork 之前的快照——子会话就停在「未分组」。
        const announced = await until(
          () =>
            follow.frames.find(
              (frame) =>
                frame.type === "upsert" && frame.workspace?.sessionIds?.includes(childId) === true,
            ),
          "fork 之后没有公告：侧栏读不到这次归属，子会话会停在「未分组」",
        );
        expect(announced.workspace?.workspaceId).toBe(sourceWorkspace);
        expect(announced.workspace?.sessionIds ?? [], "upsert 里要同时有父与子").toEqual(
          expect.arrayContaining([String(sourceId), childId]),
        );
        follow.stop();

        // 重新拉一次 baseline（列表查询面）：分组是数据，不是那一帧的偶然。
        const reread = followFrames(app);
        const baseline = await until(() => reread.frames[0], "重新订阅的 baseline 没来");
        const group = baseline.value?.items?.find((item) => item.workspaceId === sourceWorkspace);
        expect(group?.sessionIds ?? [], "重新读出来的分组里也必须有父与子").toEqual(
          expect.arrayContaining([String(sourceId), childId]),
        );
        reread.stop();
      } finally {
        await app.dispose();
      }
    },
  );
});
