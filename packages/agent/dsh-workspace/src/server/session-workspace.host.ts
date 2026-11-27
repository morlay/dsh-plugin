// `SessionWorkspace` 的 workspace 侧实现：把「建会话」解析到目录并挂到 workspace 上；
// 把「派生出的会话」挂到源会话所在的那一个（fork / 编辑 / 重试 / 重生成共用的归属口径）。
import { WorkspaceId } from "@deepseek-ai/dsh-workspace";
import { inject, Injectable } from "@morlay/zephyr";
import { AppEnv } from "@morlay/zephyr-app";
import { WorkspaceRegistry } from "../contract/workspace.contract.ts";
import {
  SessionWorkspace,
  SessionWorkspaceNotFoundError,
  type SessionId,
  type SessionWorkspaceTarget,
} from "@morlay/dsh-session";
import { WorkspaceBroadcaster } from "../workspace-broadcaster.service.ts";

@Injectable()
export class SessionWorkspaceHost extends SessionWorkspace {
  private readonly registry = inject(WorkspaceRegistry);

  private readonly stream = inject(WorkspaceBroadcaster);

  /** 请求没带 cwd 时的落点来源：`AppEnv` 的起始目录（与默认工作区同一个值）。 */
  private readonly appEnv = inject.optional(AppEnv);

  async resolve(request: {
    readonly workspaceId?: string;
    readonly cwd?: string;
  }): Promise<SessionWorkspaceTarget> {
    if (request.workspaceId !== undefined && request.cwd !== undefined) {
      throw new Error("session.create accepts workspaceId or cwd, not both");
    }
    if (request.workspaceId === undefined) {
      // 请求带的 cwd 优先；没带才问 `AppEnv`（环境事实只有一个来源，不在别处猜 cwd）。
      const cwd = request.cwd ?? this.appEnv?.defaultWorkingDirectory;
      if (cwd === undefined) {
        throw new Error(
          "session.create 需要 cwd：请求里没带，装配里也没有 AppEnv（起始目录的唯一来源）",
        );
      }
      // **只认已注册的工作区**：默认工作区是"起始目录"，由装配面在启动时登记一次
      // （`DefaultWorkspace`），这里**不按 cwd 自动创建**——请求带了陌生目录就明确失败，
      // 免得用户的工作区列表被一堆"跑过一遍的目录"塞满。
      const target = await this.registry.resolveByPath(cwd);
      if (target === undefined) {
        throw new SessionWorkspaceNotFoundError(
          `workspace: "${cwd}" 不是已注册的工作区（默认工作区是起始目录，不会按 cwd 自动创建）`,
        );
      }
      return {
        cwd: target.path,
        attach: async (sessionId): Promise<void> => {
          await target.attachSession(sessionId);
          this.stream.broadcastUpsert(String(target.id));
        },
      };
    }
    const workspaceId = request.workspaceId;
    // 品牌在工作区边界铸造一次：wire 上进来的是裸字符串，注册表按 `WorkspaceId` 索引。
    const workspace = this.registry.get(WorkspaceId(workspaceId));
    if (workspace === undefined) {
      throw new SessionWorkspaceNotFoundError(`workspace "${workspaceId}" not found`);
    }
    return {
      cwd: workspace.path,
      attach: async (sessionId): Promise<void> => {
        // 上游 `attachSession` 会按会话 header 的 cwd 校验它确实属于这个 workspace 的目录。
        // 身份是调用方铸好的 `SessionId`（契约的不变量），这里原样透传、不重复铸牌。
        await workspace.attachSession(sessionId);
        // attach 之后 `sessionIds` 变了，但这条路不走 workspace 命令：不广播的话页面上看不到新会话行。
        this.stream.broadcastUpsert(workspaceId);
      },
    };
  }

  /**
   * 把派生出的子会话挂到源会话所在的工作区，并广播这次归属。
   *
   * 上游 `session/fork` 已经 attach 过子会话（按 header cwd 校验），但 attach 不推帧：侧栏的分组
   * 读 `workspace/follow`，没有 upsert 帧子会话就停在「未分组」。所以这里补的是**广播**；
   * attach 本身是幂等的（已 accounted 时上游不写、不 bump updatedAt），再调一次只是为了覆盖
   * 「上游没 attach 上」的情形（源会话在子会话的血缘祖先里、或上游改了策略）。
   * @param sessionId - 派生出来的子会话。
   * @param sourceSessionId - 被派生的源会话。
   */
  async attachDerived(sessionId: SessionId, sourceSessionId: SessionId): Promise<void> {
    // 先认源会话的分组（子会话跟着父走）；源会话本来就不分组时退到「上游把它挂到了哪」。
    const workspace = this.workspaceOf(sourceSessionId) ?? this.workspaceOf(sessionId);
    // 两边都不在任何工作区：源不分组、子跟着不分组，这是正常的空操作，不是失败。
    if (workspace === undefined) return;
    await workspace.attachSession(sessionId);
    this.stream.broadcastUpsert(String(workspace.id));
  }

  /** 注册表里哪个工作区把这条会话算进去了（侧栏分组的唯一依据就是它）。 */
  private workspaceOf(sessionId: SessionId): ReturnType<WorkspaceRegistry["get"]> {
    return this.registry.list().find((workspace) => workspace.sessionIds.includes(sessionId));
  }
}
