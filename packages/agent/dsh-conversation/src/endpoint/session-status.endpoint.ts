// `sessionStatus` 组的**两端共用面**：组名、方法名与两端的请求/应答形状。
//
// 上游是 `@deepseek-ai/dsh-client-ui-session-status` 的 `SessionStatusService`（服务名 `sessionStatus`，
// Remote 命名空间同名）：`mark` 是 unary、`follow` 是流。形状一律从上游类型派生，不手抄。
//
// 组名与方法名的家是下面契约类上的 `@RemoteGroup({ name })` / `@RemoteMethod()`：宿主侧的
// `SessionStatusHost` 继承它，descriptor 也从这里进入口服务。
import type { SessionStatusService } from "@deepseek-ai/dsh-client-ui-session-status";
import type { AssertCoveredStrict, AssertTrue, AssertWireFace } from "@morlay/zephyr-app/client";
import type { DropParam } from "@morlay/zephyr-app/typert";
import { RemoteGroup, RemoteMethod, groupNameOf } from "@morlay/zephyr-app/remote";

export type { SessionReadAction, SessionReadFrame, SessionReadState } from "@deepseek-ai/dsh-client-ui-session-status/types";

/** 上游 `SessionStatusService` 的实例面（成员类型都从这里取，避免手抄走样）。 */
type SessionStatusUpstream = InstanceType<typeof SessionStatusService>;

/**
 * 组名（`sessionStatus`）：唯一 home 是契约类上的 `@RemoteGroup({ name })`。
 * @returns wire 组名。
 * @throws 契约类漏了装饰器（装配期就该发现，而不是把空组名塞进 deps）。
 */
export function sessionStatusGroupName(): string {
  return groupNameOf(SessionStatusEndpoint);
}

/** `sessionStatus` 组：会话的已读状态（每个连接先从一条 baseline 帧开始）。 */
@RemoteGroup({ name: "sessionStatus" })
export class SessionStatusEndpoint {
  /**
   * 订阅已读状态：baseline 之后逐条推送整条替换记录。
   * @param _signal - 载具注入的取消通道（不是 wire 参数）。
   * @returns 逐帧的已读状态。
   */
  @RemoteMethod({ mode: "stream", parameters: [] })
  follow(..._args: Parameters<SessionStatusUpstream["follow"]>): ReturnType<SessionStatusUpstream["follow"]> {
    throw new Error("sessionStatus/follow：契约类未实现（宿主侧要在子类里实现它）");
  }

  /**
   * 改一条会话的提醒或已读位置。
   * @param _sessionId - 会话身份（wire 名 `sessionId`）。
   * @param _action - 显式提醒或自动确认。
   * @returns 无值结果（失败是异常）。
   */
  @RemoteMethod({ parameters: ["sessionId", "action"] })
  async mark(..._args: Parameters<SessionStatusUpstream["mark"]>): ReturnType<SessionStatusUpstream["mark"]> {
    throw new Error("sessionStatus/mark：契约类未实现（宿主侧要在子类里实现它）");
  }
}

/**
 * 上游 `sessionStatus` 这一组的 `@Remote` 方法名（**唯一一处声明**）。
 *
 * 三份清单要对上：上游多一个方法（`remote-contract-methods.spec.ts` 的运行期枚举红）、
 * 加进联合却没实现（下面的覆盖守卫编译期红）、加进契约类却没进联合（末尾的反方向守卫红）。
 */
export type SessionStatusRemoteMethods = "follow" | "mark";

/** 流式那一条（`follow`）：`AsyncReturn` 会把流提升成 Promise，所以它单独取。 */
type SessionStatusStreamMethods = Extract<SessionStatusRemoteMethods, "follow">;

/** 不带取消信号的那条（`mark`）。 */
type SessionStatusUnaryMethods = Exclude<SessionStatusRemoteMethods, SessionStatusStreamMethods>;

/**
 * 契约的**宿主半边**：摘掉契约自己那个 `_signal` 形参（它不是 wire 参数）。
 */
type SessionStatusBare = DropParam<SessionStatusEndpoint, AbortSignal>;

/**
 * 覆盖守卫（unary）：契约对上宿主类的 wire 面（形参与返回双向）。
 */
export type SessionStatusUnaryCovered = AssertTrue<
  AssertWireFace<
    Pick<SessionStatusUpstream, SessionStatusUnaryMethods>,
    Pick<SessionStatusBare, SessionStatusUnaryMethods>
  >
>;

/**
 * 覆盖守卫（流式）：两侧都把末尾那个取消信号摘掉再比——那个 `signal` 是宿主侧取消通道，
 * 不是 wire 参数（`follow(signal)` 的线上形状是零参）。上游那一侧也要摘：它的签名同样带 `signal`。
 */
export type SessionStatusStreamCovered = AssertTrue<
  AssertWireFace<
    Pick<DropParam<SessionStatusUpstream, AbortSignal>, SessionStatusStreamMethods>,
    Pick<SessionStatusBare, SessionStatusStreamMethods>
  >
>;

/**
 * 反方向：契约类的每个成员都必须在 {@link SessionStatusRemoteMethods} 里。
 *
 * 少了这一条，往契约类上加方法却不把它放进联合，就会**绕开**上面的守卫（`Pick` 看不到它）。
 */
export type SessionStatusMethodsDeclared = AssertTrue<
  AssertCoveredStrict<SessionStatusEndpoint, Pick<SessionStatusEndpoint, SessionStatusRemoteMethods>>
>;
