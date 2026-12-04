// 测试替身里那几处「类型是品牌 / 是整张契约面，运行期只用到一两个成员」的收口。
//
// 为什么集中一处：品牌（`PeerId` / `SessionId`）在运行期就是字符串、没有可校验的品牌位；契约面替身也只
// 兑现被用到的那几个成员。判据写在这里，用例里不再各写一次断言。
import type { InvokeRemoteRequest } from "../../typert/gateway.contract.ts";
import { Connection } from "../../connection/contract.ts";
import { isObjectLike } from "../../client/shape.ts";

/** 上游 `PeerId`（品牌字符串）。 */
type PeerId = InvokeRemoteRequest["peer"]["id"];

/**
 * 值能不能当上游 `PeerId` 用。
 *
 * 上游那个 brand（`dsh-brand`）只是类型层的防混用标记：运行期就是字符串，没有品牌位可查。
 * @param value - 候选值。
 * @returns 非空字符串就算。
 */
function isPeerId(value: unknown): value is PeerId {
  return typeof value === "string" && value !== "";
}

/**
 * 造一个上游 peer id。
 * @param label - 用例里的身份（`spec-peer`）。
 * @returns 上游 `PeerId`。
 * @throws label 为空。
 */
export function peerIdOf(label: string): PeerId {
  if (!isPeerId(label)) throw new TypeError("[spec] peer id 必须是非空字符串");
  return label;
}

/** 宿主连接面里本仓用例真正用到的那一格（`rpc.intercept` 的注册面）。 */
interface ConnectionRpcStandIn {
  readonly intercept: (...args: never[]) => unknown;
}

/**
 * 宿主连接面的**局部替身**：只兑现 `rpc`（判据是 `rpc.intercept` 是函数）。
 *
 * 用例要的是「谁往 `connection.rpc` 上装拦截器」这一条；整张 `Connection` 面在 spec 里没有意义。
 * 上游若开始读别的成员，这里会先炸——判据就在这一处。
 * @param rpc - 注册面（`intercept`）。
 * @returns 宿主连接面。
 */
export function connectionStandIn(rpc: ConnectionRpcStandIn): Connection {
  const candidate = { rpc };
  if (!isConnectionStandIn(candidate)) throw new TypeError("[spec] 连接替身缺 rpc.intercept");
  return candidate;
}

/**
 * 连接替身的形状判据。
 * @param value - 候选值。
 * @returns 能不能当宿主连接面用。
 */
function isConnectionStandIn(value: unknown): value is Connection {
  if (!isObjectLike(value)) return false;
  const rpc = Reflect.get(value, "rpc");
  return isObjectLike(rpc) && typeof Reflect.get(rpc, "intercept") === "function";
}