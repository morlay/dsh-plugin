// `SessionWorkspaceHost`：会话创建落在哪个目录、建好后挂到哪个 workspace。
//
// 观察面是 **wire**（`workspace/follow` 的帧）：会话挂到 workspace 之后要有一条 `upsert`，
// 否则页面上那个工作区下不会出现新会话行。这样既不需要读 broadcaster 的实现，
// 也不需要知道帧是怎么被推出来的。
import { bootstrapApplication } from "@morlay/zephyr";
import { RemoteHandlers } from "@morlay/zephyr-app";
import { RemoteHandlersDefault } from "@morlay/zephyr-app";
import { SessionWorkspace } from "@morlay/dsh-session";
import { WorkspaceRegistry } from "@morlay/dsh-workspace";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { SessionWorkspaceHost } from "../server/session-workspace.host.ts";
import { WorkspaceBroadcaster } from "../workspace-broadcaster.service.ts";
import { WorkspaceControllerRow } from "../server/workspace-controller.host.ts";
import { FakeWorkspaceRegistry, workspaceOf } from "@morlay/dsh-workspace/testing";

/** 一条 follow 帧：本文件只读 `type` 与 `workspace` 的两个字段。 */
interface FollowFrame {
  readonly type?: string;
  readonly workspace?: { readonly workspaceId?: string; readonly sessionIds?: readonly string[] };
}

/** wire 上的帧是 `unknown`；按判别式收窄，不靠类型断言。 */
function isFollowFrame(value: unknown): value is FollowFrame {
  return typeof value === "object" && value !== null && "type" in value;
}

/** 订阅 `workspace/follow`（经 wire），收集它推出来的帧。 */
class FollowProbe {
  readonly frames: FollowFrame[] = [];

  private readonly controller = new AbortController();

  constructor(handlers: RemoteHandlers) {
    const source = handlers.stream("workspace/follow", {}, this.controller.signal);
    if (source === undefined) return;
    const iterator = source[Symbol.asyncIterator]();
    void (async () => {
      for (;;) {
        const next = await iterator.next();
        if (next.done === true) return;
        if (isFollowFrame(next.value)) this.frames.push(next.value);
      }
    })();
  }

  /** 除 baseline 之外的增量帧。 */
  get upserts(): FollowFrame[] {
    return this.frames.slice(1);
  }

  stop(): void {
    this.controller.abort();
  }
}

async function boot(paths: string[]): Promise<{
  target: SessionWorkspace;
  registry: FakeWorkspaceRegistry;
  stream: FollowProbe;
}> {
  const app = await bootstrapApplication({
    // 真 broadcaster + 真 wire 行 + 假 registry：broadcast 通过活跃 follow 流观察。
    providers: [
      FakeWorkspaceRegistry,
      WorkspaceBroadcaster,
      SessionWorkspaceHost,
      RemoteHandlersDefault,
      WorkspaceControllerRow,
    ],
    timeoutMs: 8_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  // 按**契约**取（`app.get` 认令牌）：替身的令牌是它继承的那个契约。
  const registry = app.get(WorkspaceRegistry) as FakeWorkspaceRegistry;
  for (const path of paths) {
    registry.rows.push(
      workspaceOf(path, (sessionId) => {
        registry.attached.push({ workspaceId: `w-${path}`, sessionId });
      }),
    );
  }
  return {
    target: app.get(SessionWorkspace),
    registry,
    stream: new FollowProbe(app.get(RemoteHandlers)),
  };
}

describe("SessionWorkspaceHost", { timeout: 10_000 }, () => {
  test("workspaceId：cwd 取 workspace 的路径，attach 落到 attachSession，并广播 upsert", async () => {
    const { target, registry } = await boot(["/tmp/w1"]);
    const [workspace] = registry.rows;
    const workspaceId = workspace?.id ?? "";
    const resolved = await target.resolve({ workspaceId });
    expect(resolved.cwd).toBe("/tmp/w1");
    await resolved.attach(SessionId("s1"));
    expect(registry.attached).toEqual([{ workspaceId, sessionId: "s1" }]);
  });

  test("attach 之后活跃的 follow 流收到这个 workspace 的 upsert", async () => {
    const { target, registry, stream } = await boot(["/tmp/w2"]);
    const [workspace] = registry.rows;
    const workspaceId = workspace?.id ?? "";

    // 先建立 baseline（首帧），再 attach，之后必须来一帧 upsert。
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stream.frames[0]?.type).toBe("baseline");

    await (await target.resolve({ workspaceId })).attach(SessionId("s1"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stream.upserts.map((frame) => frame.workspace?.workspaceId)).toEqual([workspaceId]);
    stream.stop();
  });

  test("cwd：解析到已注册的工作区，attach 落到它的 sessionIds 并广播", async () => {
    // 目录已注册（默认工作区就是这么来的——启动目录登记一次）；解析**不再**按 cwd 懒创建。
    const { target, registry, stream } = await boot(["/tmp/custom"]);
    const resolved = await target.resolve({ cwd: "/tmp/custom" });
    // 目录会被规范化（`realpath`），断言按后缀收窄。
    expect(resolved.cwd.endsWith("/tmp/custom"), `cwd 应是所选目录，实际 "${resolved.cwd}"`).toBe(
      true,
    );
    await resolved.attach(SessionId("s1"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 会话必须真的进了那个工作区：侧栏的会话树按 `sessionIds` 渲染，空 attach 等于"选了工作区没生效"。
    expect(registry.attached, "attach 必须落到工作区").toEqual([
      { workspaceId: expect.any(String), sessionId: "s1" },
    ]);
    // 也要广播：命令不走 workspace 命令，不推帧页面上看不到新会话行。
    expect(stream.upserts.length, "attach 之后必须广播 upsert").toBe(1);
  });

  test("workspaceId 与 cwd 同时给：拒绝（与上游同序）", async () => {
    const { target } = await boot(["/tmp/w1"]);
    await expect(target.resolve({ workspaceId: "w1", cwd: "/tmp/x" })).rejects.toThrow(
      "accepts workspaceId or cwd, not both",
    );
  });

  test("workspace 不存在：报错", async () => {
    const { target } = await boot(["/tmp/w1"]);
    await expect(target.resolve({ workspaceId: "w-missing" })).rejects.toThrow(
      'workspace "w-missing" not found',
    );
  });

  test("attachDerived：子会话挂到源会话那一组，并广播 upsert", async () => {
    const { target, registry, stream } = await boot(["/tmp/w3"]);
    const [workspace] = registry.rows;
    // 源会话先在那个工作区里（上游 fork 的子会话 cwd 继承源会话，两边同组就是这条的语义）。
    await workspace?.attachSession(SessionId("s-parent"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const before = stream.upserts.length;

    await target.attachDerived(SessionId("s-child"), SessionId("s-parent"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(workspace?.sessionIds.map(String), "子会话要进源会话那一组").toContain("s-child");
    // 没有这一帧，客户端那份工作区模型停在派生之前——侧栏里子会话落在「未分组」。
    expect(stream.upserts.length, "派生之后必须广播一次").toBe(before + 1);
    expect(stream.upserts.at(-1)?.workspace?.sessionIds, "帧里要带上父与子").toEqual(
      expect.arrayContaining(["s-parent", "s-child"]),
    );
  });

  test("attachDerived：源会话本来就不分组时是空操作（不挂、不广播）", async () => {
    const { target, registry, stream } = await boot(["/tmp/w4"]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await target.attachDerived(SessionId("s-orphan-child"), SessionId("s-orphan-parent"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // 源不分组、子跟着不分组才是对的：这里凭空 attach 会给用户造出一个他不认识的归属。
    expect(registry.attached).toEqual([]);
    expect(stream.upserts).toEqual([]);
  });
});
