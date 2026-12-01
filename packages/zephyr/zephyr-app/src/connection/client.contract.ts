// 浏览器侧的连接面（本仓自研实现，不跑上游 `client-connection` 的 `apply`）。
//
// 上游浏览器半的 `apply` 把传输、认证与全局钩子缠在一起，且它注册的服务名与宿主同名（`connection`）——
// 同一份契约面装不下两个进程的角色，所以这里单独一个契约：`client-connection`。
import type { ConnectionHandle } from "@deepseek-ai/dsh-client-connection/src/client/index.ts";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "../contract-coverage.ts";

/** 连接世代（上游 `ConnectionGeneration`）：`id` 递增，`host` 是当前连接的主机信息。 */
export type ConnectionGeneration = ConnectionHandle["generation"] extends {
  getSnapshot(): (infer Generation) | undefined;
}
  ? Generation
  : never;

/**
 * 本契约的面：**逐条取上游 `ConnectionHandle` 的成员类型**，不手抄。
 *
 * 手抄的代价已经付过一次：`rpc` 曾写成 `{ open?: … }`（上游那一位是**流**载体，浏览器传输本就省略它），
 * 而真正被上游组件调的 `call` 根本不在面里 —— 真机 `connection.rpc.call is not a function`。
 * 现在每个成员都是 `ConnectionHandle[...]`，末尾的双向守卫负责「少一条 / 多一条」当场变红。
 */
interface ClientConnectionFace {
  readonly interactions: ConnectionHandle["interactions"];
  /**
   * 连接世代：**恒有值**（未连接给 `{ id: 0, host: { home: origin } }`），比上游的 `| undefined` 窄。
   *
   * 窄得有据：消费方（上游 `ClientRemoteService.$host`、`ui-workspace`）无条件 `getSnapshot().host.home`，
   * 给 `undefined` 就是渲染期直接炸。守卫的方向②把这处窄化显式列进 Omit（见文件末）。
   */
  readonly generation: {
    getSnapshot(): ConnectionGeneration;
    subscribe(fn: () => void): () => void;
  };
  readonly isLoopback: ConnectionHandle["isLoopback"];
  /** 建一条 socket。**这条缝同时是换代的一个来源**：`open` 事件里铸一代并广播 `connection/reset`。 */
  readonly openWebSocket: ConnectionHandle["openWebSocket"];
  /** 逻辑 RPC 通道：`call` 是上游组件用的那一位（`open` 是流载体，浏览器传输省略它）。 */
  readonly rpc: ConnectionHandle["rpc"];
  /** 连接恢复状态：设置页读它渲染「重连」入口。 */
  readonly state: ConnectionHandle["state"];
  /** 立刻重连（没有长连接时可空实现）。 */
  reconnect(): void;
  /**
   * 登记「谁来报告换代」（上游 `registerGenerationSource`）。
   *
   * 我们这一形态的换代本来由自己的 socket 铸（见 `openWebSocket`），所以它是**面在、但不是我们的驱动源**：
   * 上游组件（若装进来）调它时，登记的函数会被真的跑起来，它 `ready(host)` 一次我们就铸一代。
   */
  readonly registerGenerationSource: ConnectionHandle["registerGenerationSource"];
  readonly start: ConnectionHandle["start"];
}

// 显式对齐上游注册名 `connection`（`vendor/…/client/connection/src/client/index.ts:337` 的
// `ctx.provide('connection', handle)`）：上游浏览器行按 `ctx.connection` 严格读它。
//
// 为什么与宿主面契约 `Connection`（`connection/contract.ts`）同名不冲突：**两侧是两个 `bootstrapApplication`、
// 两个 ctx**（见 `testing/two-sided.ts` 的头注），cordis 的 `reflect.provide` 是 per-ctx 的，两份同名各自在
// 自己的 store 里。真正会抛的是**同一个 ctx 里 `provide` 两次**（`reflect.ts:325-327`），所以实现行不再手工
// `provide`——名字由装配器按 `@Injectable({ name })` 发布一次。
@Injectable({ name: "connection" })
export abstract class ClientConnection implements ClientConnectionFace {
  abstract readonly interactions: ClientConnectionFace["interactions"];

  abstract readonly generation: ClientConnectionFace["generation"];

  abstract readonly isLoopback: ClientConnectionFace["isLoopback"];

  abstract readonly openWebSocket: ClientConnectionFace["openWebSocket"];

  /** 连接恢复状态（`ui-settings-general` 的设置页要读它显示"重连"）。 */
  abstract readonly state: ClientConnectionFace["state"];

  /** 立刻重连（重置退避并替换当前尝试）。 */
  abstract reconnect(): void;

  /** 登记「谁来报告换代」（本形态的换代仍由自己的 socket 铸，见面上那条注释）。 */
  abstract registerGenerationSource: ClientConnectionFace["registerGenerationSource"];

  abstract readonly rpc: ClientConnectionFace["rpc"];

  abstract readonly start: ClientConnectionFace["start"];
}

/** 方向①（上游有、我们缺）：上游浏览器半的 `connection` 面有而契约没列的成员。 */
export type ClientConnectionCovered = AssertTrue<
  AssertCoveredStrict<ConnectionHandle, ClientConnection>
>;

/** 方向②（我们多、上游没有）：契约多出来的成员。 */
/**
 * 方向②的显式窄化：`generation` 的 `getSnapshot()` 我们**保证有值**（见面上那条注释），
 * 上游允许 `| undefined`。窄化是为了让无条件的 `host.home` 读法不崩，不是漏抄。
 */
type ClientConnectionNarrowed = "generation";

/** 方向②（我们多、上游没有）：显式窄化见 {@link ClientConnectionNarrowed}，其余成员一个不许多。 */
export type ClientConnectionNoExtra = AssertTrue<
  AssertCoveredStrict<Omit<ClientConnection, ClientConnectionNarrowed>, ConnectionHandle>
>;
