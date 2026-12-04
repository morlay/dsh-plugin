// `fileReferences` 组的**两端共用面**：组名、deps 键、方法名与请求/应答形状。
//
// 输入框 `@` 的文件候选：上游是 `@deepseek-ai/dsh-api-session-controller` 那一族里的一个 namespace，
// 归对话域（会话界面的一部分）。
//
// 组名与方法名的家是下面契约类上的 `@RemoteGroup({ name })` / `@RemoteMethod()`：宿主侧的端点行继承它
// 实现方法。客户端形态不在本仓：这一组的客户端面由上游 `#fileReferences` 的 `$mount` 面提供。
//
// 方法签名从上游宿主面（`SessionFileReferences`）推（`Parameters<…>` / `ReturnType<…>`）：形状本来就在
// 那里定义，抄一遍只会多一份会漂的声明。
import type { SessionFileReferences } from "@morlay/dsh-session/contract";
import type { AssertCoveredStrict, AssertTrue, AssertWireFace } from "@morlay/zephyr-app/client";
import type { AsyncReturn, DropParam, MapParam } from "@morlay/zephyr-app/typert";
import type { Agent } from "@morlay/dsh-agent";
import type { SessionId } from "@morlay/dsh-session/endpoint";
import { RemoteGroup, RemoteMethod, groupNameOf } from "@morlay/zephyr-app/remote";

/**
 * 组名（`fileReferences`）：唯一 home 是契约类上的 `@RemoteGroup({ name })`。
 * @returns wire 组名。
 * @throws 契约类漏了装饰器（装配期就该发现，而不是把空组名塞进 deps）。
 */
export function fileReferencesGroupName(): string {
  return groupNameOf(FileReferencesEndpoint);
}

/**
 * `fileReferences` 组：某个 agent 工作目录下的文件 / 目录候选。
 */
@RemoteGroup({ name: "fileReferences" })
export class FileReferencesEndpoint {
  /**
   * 列出候选。
   * @param _agent - 目标 agent（wire 上由会话身份解析出来的那个）。
   * @param _query - `@` / `@"` 后面的路径文本。
   * @param _signal - 调用方取消。
   * @returns 确定性的、只有路径的候选。
   */
  @RemoteMethod()
  async list(
    _agent: SessionId,
    _query: Parameters<SessionFileReferences["list"]>[1],
    _signal: Parameters<SessionFileReferences["list"]>[2],
  ): ReturnType<SessionFileReferences["list"]> {
    throw new Error("fileReferences/list：契约类未实现（宿主侧要在子类里实现它）");
  }
}
/**
 * 上游 `fileReferences` 这一组的 `@Remote` 方法名（**唯一一处声明**）。
 *
 * 为什么要有这个联合：直接在 `Pick` 里写字面量时，「上游多一个 `@Remote`」不会红——`Pick` 只挑
 * 已知的那几个（`subagents/selectModelByUser` 就是这么漏成 404 的）。三份清单要对上：
 * 1. 上游真多一个方法 → `zephyr-app` 的 `__tests__/remote-contract-methods.spec.ts` 的运行期枚举红；
 * 2. 加进联合却没实现（或签名不对）→ 下面的覆盖守卫编译期红；
 * 3. 加进契约类却没进联合 → 末尾的反方向守卫编译期红。
 * 本组是上游 `SessionFileReferences` 的投影：agent-scoped（lookup 把 `Agent` 换成 wire 上的 id）。
 */

export type FileReferencesRemoteMethods = "list";

/** 上游 wire 面：去末尾 signal（走 cancellation）→ lookup 把 `Agent` 换成 id → 异步化。 */
type FileReferencesWire = AsyncReturn<
  MapParam<DropParam<SessionFileReferences, AbortSignal>, Agent, SessionId>
>;

/**
 * 覆盖守卫：契约对上**宿主类**的 wire 面（形参与返回双向，见 `AssertWireFace`）。
 *
 * **契约侧也要把末尾那个取消信号摘掉再比**：`list(agent, query, signal)` 的 `signal` 是宿主侧的
 * 取消通道（载具注入，`registerRemoteGroup` 按 `handler.length >= 2` 传），不是 wire 参数；
 * 宿主类的原文同样带它，而 wire 面没有它。所以两侧各摘一次（同 `workspaceFiles/changes`）。
 */
export type FileReferencesEndpointCovered = AssertTrue<
  AssertWireFace<
    Pick<FileReferencesWire, FileReferencesRemoteMethods>,
    Pick<DropParam<FileReferencesEndpoint, AbortSignal>, FileReferencesRemoteMethods>
  >
>;

/**
 * 反方向：契约类的每个成员都必须在 {@link FileReferencesRemoteMethods} 里。
 *
 * 少了这一条，往契约类上加方法却不把它放进联合，就会**绕开**上面的守卫（`Pick` 看不到它）。
 */
export type FileReferencesMethodsDeclared = AssertTrue<
  AssertCoveredStrict<FileReferencesEndpoint, Pick<FileReferencesEndpoint, FileReferencesRemoteMethods>>
>;
