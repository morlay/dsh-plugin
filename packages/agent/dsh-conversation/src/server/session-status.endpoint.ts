// 「会话已读状态」的**宿主半**：上游 `SessionStatusService`（服务名 `sessionStatus`，Remote 命名空间同名）。
//
// 浏览器半（`SessionStatusSlots`）按契约的 descriptor 调 `sessionStatus/follow` 与 `sessionStatus/mark`；
// 宿主缺这一行时 wire 上是
// `typert gateway: sessionStatus/follow: no active Remote method exports this endpoint`，
// 界面上表现为「提醒同步不了、请刷新页面重连」。
//
// 文件名跟着组名走（判据守「组名 → 三个面的文件名」这条映射）。
//
// 上游的 `static inject` 是 `['remoteAccess', 'sessions', 'sessionPersistence', 'typert']`：
// 四个都按下文显式交给它。契约面是 `endpoint/session-status.endpoint.ts` 的 `SessionStatusEndpoint`；
// 组名在下面 `@RemoteGroup` 上显式写一次——判据沿 `extends` 找组名时不解析 `fromCordis(A, B)`
// 这种调用表达式，显式 `name` 是它认得的形态（与契约上的 `name` 逐字一致）。
import { SessionStatusService } from "@deepseek-ai/dsh-client-ui-session-status";
import { inject, Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { RemoteAccess, TypertGateway } from "@morlay/zephyr-app";
import { SessionStore } from "@morlay/dsh-session";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import { SessionStatusEndpoint } from "@morlay/dsh-conversation/endpoint";

/**
 * 会话已读状态的宿主行。
 *
 * descriptor 走惰性通道取上游那份产物（`follow` 的流式标记与 `mark` 的两个具名参数只在那里声明过）。
 */
@Injectable()
export class SessionStatusHost extends fromCordis(SessionStatusEndpoint, SessionStatusService) {
  private readonly remoteAccess = inject(RemoteAccess);

  private readonly sessions = inject(SessionStore);

  private readonly sessionPersistence = inject(SessionPersistence);

  private readonly typert = inject(TypertGateway);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, {
      remoteAccess: this.remoteAccess,
      sessions: this.sessions,
      sessionPersistence: this.sessionPersistence,
      typert: this.typert,
    });
  }
}