// 跨工作区复制 × **真 rdb 分支**：编排在 `dsh-workspace`（`SessionWorkspaceCopyHost`），
// 派生走上游 `session/fork`（`SessionBranchingRdb`），补偿删除在本包（`discardDerivedSession`）。
//
// 这条判据以前不存在：`dsh-workspace` 的同一动作只用**内存实现**测过（`SessionBranchingInMemory`），
// 它的 `fork` 只记账、`discard` 只往数组里 push——「子会话真在库里」「补偿真删掉」两件事从没被断言过。
// 所以这里的两条都是**新买的**判据（旧实现下必红）。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionId, type SessionEvent } from "@morlay/dsh-session/contract";
import { SessionBranching } from "@morlay/dsh-session";
import { twoTurnLog } from "@morlay/dsh-session/testing";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import { WorkspaceRegistry } from "@morlay/dsh-workspace";
import { FakeWorkspaceRegistry, workspaceOf } from "@morlay/dsh-workspace/testing";
import {
  SessionWorkspaceCopyHost,
  SessionWorkspaceHost,
  WorkspaceBroadcaster,
} from "@morlay/dsh-workspace/server";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished, vi } from "vitest";
import { asRdbStore } from "../contract/session-rdb-store.contract.ts";
import { mountRows } from "./support/base.ts";
import { apiSessionRowsOf } from "./support/e2e-host.ts";
import { rows } from "./support/host.ts";

/**
 * 库里的会话 id（**DB 层**的一份全量读，不是内存记账）。
 * @param persistence - 会话持久化面。
 * @returns 会话 id 列表与总数。
 */
async function sessionsInDb(persistence: unknown): Promise<{ ids: string[]; total: number }> {
  const page = await asRdbStore(persistence).listRows();
  return { ids: page.items.map((item) => item.sessionId), total: page.total };
}

/**
 * 把一条会话真落库（内容用会话 testing 面的两轮日志）。
 * @param persistence - 会话持久化面。
 * @param id - 会话身份。
 * @param events - 要写入的事件。
 * @returns 无。
 */
async function createPersisted(
  persistence: {
    create(
      header: unknown,
    ): Promise<{ append(events: readonly SessionEvent[]): Promise<void>; close(): Promise<void> }>;
  },
  id: string,
  events: readonly SessionEvent[],
): Promise<void> {
  const header = { version: 1, id: SessionId(id), createdAt: 1, isSeeded: false } as never;
  const handle = await persistence.create(header);
  try {
    await handle.append([...events]);
  } finally {
    await handle.close();
  }
}

/**
 * 起一份整包装配（会话栈 + 本包的行 + workspace 的两行宿主 + 内存注册表）。
 * @param onAttach - 目标工作区的 attach 行为（不给就正常记账，给了就按它抛/返回）。
 * @returns 装配面、复制契约、会话持久化面、注册表与目标工作区 id。
 */
async function start(onAttach?: () => void) {
  const targetPath = await mkdtemp(join(tmpdir(), "workspace-copy-rdb-"));
  onTestFinished(() => rm(targetPath, { recursive: true, force: true }));
  const registry = new FakeWorkspaceRegistry();
  if (onAttach === undefined) await registry.create(targetPath);
  // 拒绝 attach 的那条路：按注册表自己的造行入口给一个抛错的 attach（注册表本身仍是真实现）。
  else registry.rows.push(workspaceOf(targetPath, onAttach));
  const mounted = await mountRows([
    ...rows,
    // 派生走上游 `session/fork`：整块端点面要在场（`provideApiSession()` 与它依赖的宿主面）。
    ...apiSessionRowsOf(true),
    { provide: WorkspaceRegistry, useValue: registry },
    WorkspaceBroadcaster,
    SessionWorkspaceHost,
    SessionWorkspaceCopyHost,
  ]);
  onTestFinished(() => mounted.dispose());
  await createPersisted(mounted.get(SessionPersistence) as never, "src", twoTurnLog());
  return {
    copy: mounted.get(SessionWorkspaceCopyHost),
    persistence: mounted.get(SessionPersistence),
    branching: mounted.get(SessionBranching),
    targetId: String(registry.rows[0]!.id),
    targetPath,
  };
}

describe("跨工作区复制 × 真 rdb 分支", { timeout: 30_000 }, () => {
  test("复制落成：库里真的多出子会话，且它记着切点", async () => {
    const { copy, persistence, targetId, targetPath } = await start();
    const before = await sessionsInDb(persistence);

    const copied = await copy.copyToWorkspace("src", targetId);

    const after = await sessionsInDb(persistence);
    expect(after.total - before.total, "复制没落成：库里没多出子会话").toBe(1);
    expect(after.ids, "子会话必须能在库里查到").toContain(copied.sessionId);
    const child = await asRdbStore(persistence).load(copied.sessionId);
    // 血缘 = **切点**不是父 id：上游 `session/fork` 不往 header 写父引用，只记继承前缀长度。
    expect(child.inheritedEventCount, "子会话要记着继承了几条").toBeGreaterThan(0);
    expect(child.meta.cwd, "复制要把 cwd 换到目标工作区").toBe(targetPath);
  });

  test("attach 被拒：补偿把子会话从库里真删掉（不留孤儿）", async () => {
    const { copy, persistence, branching, targetId } = await start(() => {
      throw new Error("workspace 拒绝了 attach");
    });
    // **先证它真的存在过**，否则「删掉了」与「从没建过」在库里长得一模一样（白断）。
    // 探的是真实例的 `fork`：语义没被替换，只多读一次库。
    const forked = branching.fork.bind(branching);
    const seen: string[] = [];
    vi.spyOn(branching, "fork").mockImplementation(async (sourceId, options) => {
      const fork = await forked(sourceId, options);
      const ids = (await sessionsInDb(persistence)).ids;
      seen.push(String(fork.sessionId));
      expect(ids, "派生的子会话必须先真在库里（否则下面的「删掉」是白断）").toContain(
        String(fork.sessionId),
      );
      return fork;
    });
    const before = await sessionsInDb(persistence);

    await expect(copy.copyToWorkspace("src", targetId)).rejects.toThrow(/attach/u);

    const after = await sessionsInDb(persistence);
    expect(seen, "这条路径必须真的派生过一次").toHaveLength(1);
    expect(after.total, "补偿没真删：库里留下了孤儿会话").toBe(before.total);
    expect(after.ids, "库里不该出现新会话").toEqual(before.ids);
  });
});
