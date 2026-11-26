// 分支原语的端口（`SessionBranching`，L2：真装配 + 真库）：跨域编排只要两件事——派生一条子会话、
// 失败时撤掉这次派生。判据：子会话的 header（换过的 cwd）、父会话不动、discard 之后库里只剩源会话、
// 且**活子会话真的停了**（拿它的句柄再写一次会抛）。
//
// 派生走上游 `session/fork`，所以装配要带 `provideApiSession()` 那一整块（`apiSessionRowsOf`）。
import { SessionId } from "@morlay/dsh-session/contract";
import { SessionBranching } from "@morlay/dsh-session";
import { meta, turnLog } from "@morlay/dsh-session/testing";
import { WorkspaceRegistry } from "@morlay/dsh-workspace";
import { FakeWorkspaceRegistry } from "@morlay/dsh-workspace/testing";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import { asRdbStore } from "@morlay/session-rdb";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { mountRows, type MountedRows } from "../../__tests__/support/base.ts";
import { apiSessionRowsOf } from "../../__tests__/support/e2e-host.ts";
import { rows } from "../../__tests__/support/host.ts";

async function start(): Promise<MountedRows> {
  // 上游会话端点行要 `workspaceRegistry`：工作区记录不归本包，测试给内存注册表（值条目，装配期就位）。
  const mounted = await mountRows([...rows, ...apiSessionRowsOf(true)], {
    services: [{ provide: WorkspaceRegistry, useValue: new FakeWorkspaceRegistry() }],
  });
  onTestFinished(() => mounted.dispose());
  return mounted;
}

/** 落一条真会话（冷库即可：上游 fork 用 `sessionQuery` 读源）。 */
async function seedSession(mounted: MountedRows, id: string): Promise<number> {
  const persistence = mounted.get(SessionPersistence);
  const handle = await persistence.create(meta(id, "/work"));
  const log = turnLog(0, 1, { users: [{ id: id + "-u", text: "要复制的会话" }] });
  await handle.append(log);
  await handle.close();
  return log.length;
}

async function idsInStore(mounted: MountedRows): Promise<string[]> {
  const rowsPage = await asRdbStore(mounted.get(SessionPersistence)).listRows({ limit: 10 });
  return rowsPage.items.map((item) => item.sessionId).sort();
}

describe("SessionBranching 端口", () => {
  test("fork 换来子会话的 cwd、父会话不动；discard 把这次派生收干净", async () => {
    const mounted = await start();
    const branching = mounted.get(SessionBranching);
    const persistence = mounted.get(SessionPersistence);
    const length = await seedSession(mounted, "copy-source");

    const fork = await branching.fork(SessionId("copy-source"), { cwd: "/target" });

    // 子会话：cwd 换成目标目录（workspace 的 attach 校验的就是这一条），前缀 seq 从 0 连续。
    const reader = await persistence.open(fork.sessionId, "read");
    expect(reader.header).toMatchObject({ cwd: "/target", isSeeded: true });
    const child = await reader.read();
    await reader.close();
    // 前缀原样继承，切点之后由上游补一条继承标记（`session/end-seed`），整段 seq 从 0 连续。
    expect(child.events.slice(0, length).map((event) => event.seq)).toEqual(
      Array.from({ length }, (_value, index) => index),
    );
    expect(child.events.at(-1)?.type).toBe("session/end-seed");
    expect(child.events.map((event) => event.seq)).toEqual(
      Array.from({ length: child.events.length }, (_value, index) => index),
    );
    expect(await idsInStore(mounted)).toEqual(["copy-source", String(fork.sessionId)].sort());
    // 派生不是移动：源会话原样还在。
    expect((await asRdbStore(persistence).load("copy-source")).events).toHaveLength(length);

    // 补偿删除：库里只剩源会话，且**写不进去了**（试写一次要抛，不是断言句柄内部状态）。
    await fork.discard();
    expect(await idsInStore(mounted)).toEqual(["copy-source"]);
    // 验的是契约（写不进去），不是句柄内部状态：真去开一次写句柄并追加，整段要抛。
    await expect(
      (async () => {
        const writer = await persistence.open(fork.sessionId, "write");
        try {
          await writer.append([{ ...child.events[0]!, seq: 0 }] as never);
        } finally {
          await writer.close().catch(() => undefined);
        }
      })(),
    ).rejects.toThrow(/not.?found|closed|disposed|unknown|no such/iu);
  });

  test("源会话不存在：fork 抛错（不静默造一条空会话）", async () => {
    const mounted = await start();
    const branching = mounted.get(SessionBranching);

    await expect(branching.fork(SessionId("absent"))).rejects.toThrow(/not.?found/u);
    expect(await idsInStore(mounted)).toEqual([]);
  });
});
