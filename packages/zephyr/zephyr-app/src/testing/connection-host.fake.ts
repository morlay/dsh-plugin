// 宿主连接面的**测试替身**：只兑现"谁往 `connection.fetch` 注册了 HTTP 路由"这一件事。
//
// 装配里装真 `provideConnection()` 要 `webServer` / `credentials` 一整套；只验"某行把路由登记进宿主"
// 的 spec 用它就够了（这也是上游 `fileUploads` 构造期唯一用到的宿主面）。
import type { ConnectionFetchRoute, ConnectionTrustRequest } from "@deepseek-ai/dsh-client-connection";
import { Injectable } from "@morlay/zephyr";
import { Connection } from "@morlay/zephyr-app/contract";

/** 进程内 owner peer（上游 `PeerScope`；契约从 `Connection["browserPeer"]` 取同一份类型）。 */
type PeerScope = Connection["browserPeer"];
import { isObjectLike } from "../client/shape.ts";

/** 一条登记进来的 fetch 路由（判据只看 `path`）。 */
export interface RegisteredFetchRoute {
  readonly path: string;
}

/**
 * 进程内 owner peer 的**替身**：上游这条路只读 `signal` / `principal` / `interactions`。
 *
 * `PeerScope` 的 `id` 是品牌字符串（`PeerId`）、`ctx` 是 cordis 面：运行期没有可校验的品牌位，
 * 这份替身也没有装配 ctx。所以判据落在**真能查**的那几项上，并在文档里点明缺的两项——
 * 上游哪天开始读 `peer.ctx`，这里就该改成拿真 peer。
 * @param candidate - 候选替身。
 * @returns 能当 `PeerScope` 用。
 */
function isPeerScope(candidate: unknown): candidate is PeerScope {
  if (!isObjectLike(candidate)) return false;
  if (typeof Reflect.get(candidate, "id") !== "string") return false;
  if (!isObjectLike(Reflect.get(candidate, "signal"))) return false;
  if (!isObjectLike(Reflect.get(candidate, "principal"))) return false;
  const interactions = Reflect.get(candidate, "interactions");
  if (interactions !== "answer" && interactions !== "none") return false;
  return typeof Reflect.get(candidate, "dispose") === "function";
}

/**
 * 造一份 owner peer 替身。
 * @returns 能当 `PeerScope` 用的替身。
 * @throws 替身形状不对（构造期就能发现，别等到上游读它）。
 */
function ownerPeerOf(): PeerScope {
  const candidate = {
    id: "spec-owner",
    principal: { kind: "owner" },
    signal: new AbortController().signal,
    interactions: "none",
    dispose: async (): Promise<void> => {},
  };
  if (!isPeerScope(candidate)) throw new TypeError("[spec] owner peer 替身形状不对");
  return candidate;
}

@Injectable()
export class FakeConnectionHost extends Connection {
  /** 登记过的路由（按登记顺序）。 */
  readonly routes: RegisteredFetchRoute[] = [];

  readonly rpc: Connection["rpc"] = {
    handle: () => async () => {},
    intercept: () => async () => {},
  };

  readonly fetch: Connection["fetch"] = {
    register: (route: ConnectionFetchRoute): (() => Promise<void>) => {
      this.routes.push({ path: route.path });
      return async () => {};
    },
  };

  createSharedFetchHandler(): never {
    throw new Error("spec: 不建共享分派器");
  }

  admit(_request: ConnectionTrustRequest): never {
    throw new Error("spec: 不接连接");
  }

  readonly browserPeer = ownerPeerOf();
}