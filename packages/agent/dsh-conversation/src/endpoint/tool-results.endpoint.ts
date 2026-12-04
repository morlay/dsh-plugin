// `toolResults` 组的**两端共用面**：组名、deps 键、方法名与那条流的帧形状。
//
// 上游是 `@deepseek-ai/dsh-client-ui-trajectory` 的 host 入口（轨迹视图要的工具结果流）；
// 宿主行随会话端点一起归对话域。
//
// 组名与方法名的家是下面契约类上的 `@RemoteGroup({ name })` / `@RemoteMethod({ mode: "stream" })`：
// 宿主侧（`server/tool-results.endpoint.ts`）继承它实现方法。客户端形态不在本仓：这一组的
// 客户端面由上游 `@deepseek-ai/dsh-client-ui-trajectory` 的 `$mount` 面提供。
import type {
  SessionToolResultRequest,
  SessionToolResultValue,
} from "@deepseek-ai/dsh-client-ui-trajectory";
import type SessionToolResultsHost from "@deepseek-ai/dsh-client-ui-trajectory";
import type { AssertCoveredStrict, AssertTrue, AssertWireFace } from "@morlay/zephyr-app/client";
import type { AsyncReturn, DropParam } from "@morlay/zephyr-app/typert";
import { RemoteGroup, RemoteMethod } from "@morlay/zephyr-app/remote";

/**
 * `toolResults` 组：一条工具结果流。
 *
 * 帧**不**包 `RemoteResult`（流式方法与 `workspace/follow` 同口径：帧本身即业务值）。
 */
@RemoteGroup({ name: "toolResults" })
export class ToolResultsEndpoint {
  /**
   * 逐帧给出某条工具结果的「可用性 + 当前值」。
   * @param _request - 会话身份与那一条工具结果的序号（descriptor 的 `request` 参数）。
   * @param _signal - wire 的取消信号（流承载关闭时 abort）。
   * @returns 逐帧的工具结果。
   */
  @RemoteMethod({ mode: "stream" })
  watch(
    _request: SessionToolResultRequest,
    _signal: AbortSignal,
  ): AsyncIterable<SessionToolResultValue> {
    throw new Error("toolResults/watch：契约类未实现（宿主侧要在子类里实现它）");
  }
}
/**
 * 上游 `toolResults` 这一组的 `@Remote` 方法名（**唯一一处声明**）。
 *
 * 为什么要有这个联合：直接在 `Pick` 里写字面量时，「上游多一个 `@Remote`」不会红——`Pick` 只挑
 * 已知的那几个（`subagents/selectModelByUser` 就是这么漏成 404 的）。三份清单要对上：
 * 1. 上游真多一个方法 → `zephyr-app` 的 `__tests__/remote-contract-methods.spec.ts` 的运行期枚举红；
 * 2. 加进联合却没实现（或签名不对）→ 下面的覆盖守卫编译期红；
 * 3. 加进契约类却没进联合 → 末尾的反方向守卫编译期红。
 * 本组是上游 `SessionToolResults` 的投影（`@Remote({ mode: 'stream' })` 的 `watch`）。
 */

export type ToolResultsRemoteMethods = "watch";

/** 上游 wire 面：去末尾 signal（走 cancellation）→ 异步化（流不包 Promise；本组无 lookup 形参）。 */
type ToolResultsWire = AsyncReturn<DropParam<SessionToolResultsHost, AbortSignal>>;

/**
 * 覆盖守卫：契约对上**宿主类**的 wire 面（形参与返回双向，见 `AssertWireFace`）。
 *
 * **契约侧也要把末尾那个取消信号摘掉再比**：`watch(request, signal)` 的 `signal` 是宿主侧的取消
 * 通道（载具注入，`registerRemoteGroup` 按 `handler.length >= 2` 传），不是 wire 参数。
 */
export type ToolResultsEndpointCovered = AssertTrue<
  AssertWireFace<
    Pick<ToolResultsWire, ToolResultsRemoteMethods>,
    Pick<DropParam<ToolResultsEndpoint, AbortSignal>, ToolResultsRemoteMethods>
  >
>;

/**
 * 反方向：契约类的每个成员都必须在 {@link ToolResultsRemoteMethods} 里。
 *
 * 少了这一条，往契约类上加方法却不把它放进联合，就会**绕开**上面的守卫（`Pick` 看不到它）。
 */
export type ToolResultsMethodsDeclared = AssertTrue<
  AssertCoveredStrict<ToolResultsEndpoint, Pick<ToolResultsEndpoint, ToolResultsRemoteMethods>>
>;