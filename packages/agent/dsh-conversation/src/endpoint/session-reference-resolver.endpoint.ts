// `sessionReferenceResolver` 组的**两端共用面**：组名、deps 键、方法名与请求/应答形状。
//
// `@` 菜单的会话候选：上游是 `@deepseek-ai/dsh-session-reference`，归对话域（会话引用是对话界面的一部分）。
//
// 组名与方法名的家是下面契约类上的 `@RemoteGroup({ name })` / `@RemoteMethod()`：宿主侧的端点行继承它
// 实现方法；浏览器侧的客户端形态是 `ui/session-reference-resolver.endpoint.client.ts`（挂载在它的 `onInit` 里）。
//
// 方法签名从上游宿主面（`SessionReferenceResolver`）推（`Parameters<…>` / `ReturnType<…>`）：wire 上的方法名
// 是 `candidates`，上游的公开实现叫 `remoteExportCandidates`（`@Remote("candidates")`）——名字的 home 在
// 下面这个契约类的实参上，调用点不写字符串。
import type { SessionReferenceResolver } from "@deepseek-ai/dsh-session-reference";
import type { AssertCoveredStrict, AssertTrue, AssertWireFace } from "@morlay/zephyr-app/client";
import type { AsyncReturn, DropParam, MapParam } from "@morlay/zephyr-app/typert";
import type { Agent } from "@morlay/dsh-agent";
import type { SessionId } from "@morlay/dsh-session/endpoint";
import { RemoteGroup, RemoteMethod, groupNameOf } from "@morlay/zephyr-app/remote";

/**
 * 组名（`sessionReferenceResolver`）：唯一 home 是契约类上的 `@RemoteGroup({ name })`。
 * @returns wire 组名。
 * @throws 契约类漏了装饰器（装配期就该发现，而不是把空组名塞进 deps）。
 */
export function sessionReferenceGroupName(): string {
  return groupNameOf(SessionReferenceEndpoint);
}

/**
 * `sessionReferenceResolver` 组：会话引用的候选（按工作目录亲和度排序）。
 */
@RemoteGroup({ name: "sessionReferenceResolver" })
export class SessionReferenceEndpoint {
  /**
   * 列出会话候选。
   * @param _agent - 目标 agent（自己会被排除，它的 cwd 决定排序）。
   * @param _query - 可选的大小写不敏感子串（会话 id / cwd / 标题）。
   * @param _signal - 可选的取消边界。
   * @returns 带规范 mention 标签与展示标题的候选。
   */
  @RemoteMethod({ parameters: ["agentId", "query"] })
  async candidates(
    _agent: SessionId,
    _query: Parameters<SessionReferenceResolver["remoteExportCandidates"]>[1],
    _signal: Parameters<SessionReferenceResolver["remoteExportCandidates"]>[2],
  ): ReturnType<SessionReferenceResolver["remoteExportCandidates"]> {
    throw new Error("sessionReferenceResolver/candidates：契约类未实现（宿主侧要在子类里实现它）");
  }
}
/**
 * 上游 `sessionReferenceResolver` 这一组的 `@Remote` 方法名（**唯一一处声明**）。
 *
 * 为什么要有这个联合：直接在 `Pick` 里写字面量时，「上游多一个 `@Remote`」不会红——`Pick` 只挑
 * 已知的那几个（`subagents/selectModelByUser` 就是这么漏成 404 的）。三份清单要对上：
 * 1. 上游真多一个方法 → `zephyr-app` 的 `__tests__/remote-contract-methods.spec.ts` 的运行期枚举红；
 * 2. 加进联合却没实现（或签名不对）→ 下面的覆盖守卫编译期红；
 * 3. 加进契约类却没进联合 → 末尾的反方向守卫编译期红。
 * 本组是上游 `SessionReferenceResolver` 的投影：`@Remote("candidates")` 的方法名就是 `candidates`，
 * 上游的实现方法叫 `remoteExportCandidates`（名字的 home 在契约上，不在这里）。
 */

export type SessionReferenceRemoteMethods = "candidates";

/**
 * 上游实现类里的方法名（wire 名 → 实现名）。
 *
 * 上游把它写成 `@Remote('candidates') remoteExportCandidates(...)`（`vendor/.../session-reference/src/index.ts:305`）：类型层的成员名是
 * `remoteExportCandidates`，wire 名才是 `candidates`。守卫要比较的是**wire 名**，所以先做这次改名。
 */
type WireToHost = { readonly candidates: "remoteExportCandidates" };

/**
 * 上游 wire 面：去末尾 signal → lookup 把 `Agent` 换成 wire 上的 id → 异步化，
 * 再把实现名换回 wire 名（见 {@link WireToHost}）。
 */
type SessionReferenceHostWire = AsyncReturn<
  MapParam<DropParam<SessionReferenceResolver, AbortSignal>, Agent, SessionId>
>;

type SessionReferenceWire = {
  [Wire in keyof WireToHost]: SessionReferenceHostWire[WireToHost[Wire]];
};

export type SessionReferenceEndpointCovered = AssertTrue<
  AssertWireFace<
    Pick<SessionReferenceWire, SessionReferenceRemoteMethods>,
    Pick<DropParam<SessionReferenceEndpoint, AbortSignal>, SessionReferenceRemoteMethods>
  >
>;

/**
 * 反方向：契约类的每个成员都必须在 {@link SessionReferenceRemoteMethods} 里。
 *
 * 少了这一条，往契约类上加方法却不把它放进联合，就会**绕开**上面的守卫（`Pick` 看不到它）。
 */
export type SessionReferenceMethodsDeclared = AssertTrue<
  AssertCoveredStrict<SessionReferenceEndpoint, Pick<SessionReferenceEndpoint, SessionReferenceRemoteMethods>>
>;
