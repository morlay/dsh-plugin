// 数据面的分支原语（`SessionBranching` 的实现）：派生一条子会话 + 撤掉这次派生。
//
// 派生调上游 `session/fork`（前缀边界 / seed / 血缘 / 迁移预检 / 工作区归属都归它），本包只补上游没有的
// 那两句：把子会话搬到目标目录（`rehomeSession`），以及 attach 失败时的补偿删除。
import { SessionId } from "@morlay/dsh-session/contract";
import { SessionBranching, type SessionFork, type SessionForkOptions } from "@morlay/dsh-session";
import { WorkspaceRegistry } from "@morlay/dsh-workspace";
import { SessionControllerService } from "@morlay/dsh-conversation/contract";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import { inject, Injectable, type Context, type OnInit } from "@morlay/zephyr";
import { asRdbStore } from "../contract/session-rdb-store.contract.ts";

@Injectable()
export class SessionBranchingRdb extends SessionBranching implements OnInit {
  private readonly persistence = inject(SessionPersistence);

  // 会话端点行**晚于本行**装配（它在另一段清单里），所以按名字在**调用时**读：
  // `inject.optional` 是装配期一次性求值，那时它还没发布，读到的是 undefined 且不会再更新。
  private row: Context | undefined;

  // 工作区**可选**：没有它也能派生，只是不从源工作区 detach（本行不认识 workspace 域，只按端口用）。
  private readonly workspaces = inject.optional(WorkspaceRegistry);

  onInit(ctx: Context): void {
    this.row = ctx;
  }

  async fork(sourceId: SessionId, options?: SessionForkOptions): Promise<SessionFork> {
    const controller = this.row?.get("sessionController", false) as
      | SessionControllerService
      | undefined;
    if (controller === undefined) {
      throw new Error(
        "session-rdb: 装配里没有 sessionController；派生走上游 session/fork，它由 provideApiSession() 那一行提供",
      );
    }
    const forked = await controller.fork({ sessionId: sourceId });
    const child = SessionId(String(forked.sessionId));
    const store = asRdbStore(this.persistence);
    const cwd = options?.cwd;
    if (cwd !== undefined) {
      await store.rehomeSession(String(child), cwd);
      await this.detachFromSourceWorkspaces(child);
    }
    return {
      sessionId: child,
      // 撤销走本域自己的补偿删除（停活会话 + 关写句柄 + 清记账 + 删行），不借用户删除那条守卫。
      discard: async (): Promise<void> => {
        await store.discardDerivedSession(String(child));
      },
    };
  }

  // 上游 fork 会把子会话挂到**源会话**的工作区（`forkWorkspace`）：换了目录之后要从那边摘掉，
  // 否则同一条会话同时属于两个工作区。源本来没有工作区时这里什么都不做（detach 幂等）。
  private async detachFromSourceWorkspaces(child: SessionId): Promise<void> {
    const workspaces = this.workspaces;
    if (workspaces === undefined) return;
    for (const workspace of workspaces.list() as readonly {
      sessionIds: readonly SessionId[];
      detachSession(id: SessionId): Promise<void>;
    }[]) {
      if (!workspace.sessionIds.includes(child)) continue;
      await workspace.detachSession(child);
    }
  }
}
