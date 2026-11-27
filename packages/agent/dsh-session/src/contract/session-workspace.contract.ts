// 「会话归属到哪个目录 / 哪个 workspace」的接缝（host 侧）。
//
// 为什么单独一条接缝：会话创建需要 workspace 的路径，并在建好后把会话挂到 workspace 上（更新 `sessionIds`），
// 而 `@morlay/dsh-session` **不能**依赖 `@morlay/dsh-workspace`（后者已依赖前者，反向会成环）。
// 这里声明「解析目标 + 事后挂载 + 派生后归组」三件事，实现由 workspace 那一侧提供，装配层把它们接起来。
//
// 本仓自有的端口：上游没有对应的服务名，所以不带 `@Injectable({ name })`。
import type { SessionId } from "@deepseek-ai/dsh-session";
import { Injectable } from "@morlay/zephyr";

/** 一次会话创建的目标。 */
export interface SessionWorkspaceTarget {
  /** 会话的 cwd（workspace 的路径，或调用方显式给的目录）。 */
  readonly cwd: string;
  /**
   * 把刚建好的会话挂到目标上（有 workspace 时更新它的 `sessionIds`）。
   *
   * 不变量：**收品牌 `SessionId`**，不是裸字符串——身份在 `dsh-session` 这一侧已经铸好
   * （`SessionControllerHost.createForRemote` 建 header 时铸的那一个），实现方原样转给上游
   * `Workspace.attachSession`，两侧不各自再铸一次。
   * @param sessionId - 新建会话的身份。
   */
  attach(sessionId: SessionId): Promise<void>;
}

/**
 * 目标工作区不在注册表里：`resolve` 的**可判定失败**。
 *
 * 为什么要一个类：「这个工作区不存在」与「解析本身失败」不能混成一条——建会话的调用方要能
 * 按 `instanceof` 分开处理（前者是用户可选的输入问题，后者是装配问题），不解析文案。
 */
export class SessionWorkspaceNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionWorkspaceNotFoundError";
  }
}

@Injectable()
export abstract class SessionWorkspace {
  /**
   * 解析这次创建落在哪个目录、事后挂到哪个 workspace。
   * @param request - `workspaceId` 与 `cwd` 互斥（与上游 `session/create` 一致）。
   * @returns 目标目录与挂载动作。
   */
  abstract resolve(request: {
    readonly workspaceId?: string;
    readonly cwd?: string;
  }): Promise<SessionWorkspaceTarget>;

  /**
   * 把派生出来的子会话挂到**源会话所在的那个工作区**，并把这次归属广播出去。
   *
   * 为什么不能只靠上游：`session/fork` 自己会把子会话 attach 到源会话的工作区（按 header cwd 校验，
   * fork 的子会话 cwd = 源 cwd，所以校验通过），但它**不广播**——侧栏的分组读 `workspace/follow`
   * 的帧，没有帧这一行就永远停在「未分组」。建会话那条路（`resolve` + `attach`）已经在 attach 后广播，
   * 派生这条路同样要，所以在这里补一个动作，而不是让每个派生调用方各自广播。
   *
   * 不变量：源会话与子会话都不在任何工作区时是**正常的空操作**（源不分组，子跟着不分组），不是失败。
   * @param sessionId - 派生出来的子会话。
   * @param sourceSessionId - 被派生的源会话。
   */
  abstract attachDerived(sessionId: SessionId, sourceSessionId: SessionId): Promise<void>;
}
