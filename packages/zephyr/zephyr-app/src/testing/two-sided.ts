// 双端装配的**通用工厂**：host 与 client 是两个 `bootstrapApplication`、两个 ctx。
//
// 每个「前后端一起跑」的 spec 都写一遍「起 host → 起 client → 传执行面 → finally 两个 dispose」
// 只会写出四种略有差别、都容易漏 dispose 的版本。这里一次写对，spec 只声明两边的 providers。
//
// 唯一的桥是 `provideLocalRemote`：client 只持 `Remote`，调用落到 host 的 `RemoteHandlers.invoke`。
import { bootstrapApplication, type App, type ProviderEntry } from "@morlay/zephyr";
import { onTestFinished } from "vitest";
import { RemoteHandlers } from "../api-gateway/remote-handlers.contract.ts";
import { TypertGateway } from "../typert/gateway.contract.ts";
import { provideLocalRemote } from "./provide.ts";
import type { StreamOpener } from "./local-remote.ts";
import type { InvokeRemoteRequest } from "../typert/gateway.contract.ts";
import { isRecord, propertyOf } from "../client/shape.ts";

/** 上游 `PeerScope` 在调用面上的那一格（`InvokeRemoteRequest["peer"]`）。 */
type InvokePeer = InvokeRemoteRequest["peer"];

/**
 * 调用用到的 peer 面：上游读 `signal`（`assertPeerLive`）与 `principal`（转发事件那条路）。
 *
 * 判据落在**真能查**的那两项（`PeerScope` 的 `id` 是品牌字符串、`ctx` 是 cordis 面，替身给不出、
 * 运行期也没有品牌位可校验）。这份替身只在双端装配的测试里用；上游哪天读更多，这里会先炸。
 * @param value - 候选替身。
 * @returns 能不能当上游 peer 用。
 */
function isInvokePeer(value: unknown): value is InvokePeer {
  return (
    isRecord(value) &&
    typeof Reflect.get(value, "kind") === "string" &&
    isRecord(Reflect.get(value, "principal")) &&
    isRecord(Reflect.get(value, "signal"))
  );
}

/**
 * 造一份「本机 host」的 peer 替身。
 * @param signal - 取消信号（调用方给了就用它）。
 * @returns 上游 peer。
 * @throws 替身形状不对。
 */
function hostPeerOf(signal: AbortSignal): InvokePeer {
  const candidate = { kind: "host", signal, principal: { kind: "owner" } };
  if (!isInvokePeer(candidate)) throw new TypeError("[spec] host peer 替身形状不对");
  return candidate;
}

/**
 * 一次上游调用的请求面（`TypertGateway.stream` 收的就是它）。
 *
 * 只填本仓真用得上的四项（端点 / 命名参数 / 信号 / peer）；其余可选字段由上游按缺省处理。
 * @param endpoint - `<namespace>/<method>`。
 * @param payload - 命名参数。
 * @param signal - 取消信号。
 * @param peer - 这次调用代表的 peer。
 * @returns 上游请求面。
 */
function invokeRequestOf(
  endpoint: string,
  payload: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
  peer: InvokePeer,
): InvokeRemoteRequest {
  const [namespace, method] = endpoint.split("/");
  const candidate = {
    endpoint: { namespace: String(namespace), method: String(method) },
    args: payload,
    signal,
    peer,
  };
  if (!isInvokeRequest(candidate)) throw new TypeError(`[spec] ${endpoint} 的调用面形状不对`);
  return candidate;
}

/**
 * 上游请求面的形状判据（端点两项 + `args` + `signal` + `peer`）。
 * @param value - 候选请求面。
 * @returns 能不能当上游请求用。
 */
function isInvokeRequest(value: unknown): value is InvokeRemoteRequest {
  if (!isRecord(value)) return false;
  const endpoint = propertyOf(value, "endpoint");
  return (
    isRecord(endpoint) &&
    typeof endpoint["namespace"] === "string" &&
    typeof endpoint["method"] === "string" &&
    isRecord(propertyOf(value, "args")) &&
    isRecord(propertyOf(value, "signal")) &&
    isInvokePeer(propertyOf(value, "peer"))
  );
}

/** 双端装配的声明。 */
export interface TwoSidedBoot {
  /** host 侧（后端）的 providers。 */
  readonly createHost: () => readonly ProviderEntry[];
  /**
   * client 侧（前端）的 providers；不传就只起 host。
   *
   * 参数是已起好的 host：需要走传输的用 `provideLocalRemote(...)` 接上，
   * 典型写法 `(host) => [...provideLocalRemote(hostInvokerOf(host)), ...clientRows]`。
   */
  readonly createClient?: (host: App) => readonly ProviderEntry[];
}

/** 起好的两个装配。 */
export interface TwoSided {
  /** 后端。 */
  readonly host: App;
  /** 前端（没声明 `createClient` 时是 `undefined`）。 */
  readonly client: App | undefined;
  /** 先 client 后 host，逆序卸载。 */
  dispose(): Promise<void>;
}

/**
 * 把一个 host 装配的端点执行面交给 client 的传输。
 * @param host - 已起好的 host app。
 * @returns `EndpointInvoker`。
 */
export function hostInvokerOf(host: App) {
  const handlers = host.get(RemoteHandlers);
  const gateway = host.tryGet(TypertGateway);
  return async (
    endpoint: string,
    payload: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ) => {
    // 路由与线上同一口径：自研 `@RemoteGroup` 在 `RemoteHandlers` 里，上游 `@Remote` 服务
    // （`terminal/*`、`settings/*` 这些适配行）在 typert 网关上。少了后一条，全链路用例只能看见自研组。
    if (handlers.has(endpoint)) return handlers.invoke(endpoint, payload, signal);
    if (gateway === undefined) return handlers.invoke(endpoint, payload, signal);
    // 上游 unary 方法在 descriptor 上声明 `cancellation` 时要读 `signal.aborted`：
    // 调用方没给就铸一个「永不 abort」的（**不是超时**——上游没要求超时）。
    // peer 是上游的 `PeerScope`：`assertPeerLive` 读它的 `signal`（`gateway/src/index.ts:1284`），
    // remote 事件那条路读 `principal`。缺一个就会报 `reading 'signal'` / `reading 'principal'`——
    // 那不是逻辑错，是替身缺字段。
    const peer = hostPeerOf(signal ?? new AbortController().signal);
    const result = await gateway.dispatchWire(
      endpoint,
      { args: payload },
      signal ?? new AbortController().signal,
      peer,
    );
    if (result.ok) return result.value;
    throw new Error(`[remote] ${endpoint} 失败：${result.error.code}：${result.error.message}`);
  };
}

/**
 * 把一个 host 装配的**流式**执行面交给 client 的传输（`workspace/follow` / `session/control` 这类）。
 * @param host - 已起好的 host app。
 * @returns `(endpoint, payload, signal) => 帧序列`。
 */
export function hostStreamOpenerOf(host: App): StreamOpener {
  const handlers = host.get(RemoteHandlers);
  const gateway = host.tryGet(TypertGateway);
  return (endpoint, payload, signal) => {
    const source = handlers.stream(endpoint, payload, signal);
    if (source !== undefined) return source;
    if (gateway !== undefined) return upstreamStreamOf(gateway, endpoint, payload, signal);
    throw new Error(`[remote] ${endpoint} 没有流式实现：检查对应的服务有没有注册它`);
  };
}

/**
 * 上游（typert 注册的）流式端点：网关按 descriptor 打开，帧原样往下给。
 * @param gateway - host 的 typert 网关。
 * @param endpoint - `<namespace>/<method>`。
 * @param payload - wire 的命名参数。
 * @param signal - 取消信号。
 * @returns 帧序列。
 */
function upstreamStreamOf(
  gateway: TypertGateway,
  endpoint: string,
  payload: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): AsyncIterable<unknown> {
  return {
    [Symbol.asyncIterator]: () =>
      (async function* frames(): AsyncGenerator {
        const stream = await gateway.stream(
          invokeRequestOf(endpoint, payload, signal, hostPeerOf(signal)),
        );
        for await (const frame of stream) yield frame;
      })(),
  };
}

/**
 * `bootTwoSided` 的收尾钩子。
 *
 * 传 `appEnv` 的 spec 直接把它当第二参数给（`bootTwoSided({…}, appEnv)`）：它的 `onCleanup` 就是清理链。
 */
export interface TwoSidedHooks {
  /**
   * 清理链登记口（`appEnv.onCleanup`）。
   *
   * 有它时**不**用 `onTestFinished`：vitest 里 fixture 的清理跑在 `onTestFinished` 之前（实测）。
   * 那样卸载发生在临时目录被删之后，dispose 期间的落盘会把 `sessions/` 写回已删除的根。
   */
  readonly onCleanup?: (fn: () => Promise<void>) => void;
}

/**
 * 起 host（可选再起 client），返回可 `dispose` 的两端。
 * @param boot - 两边的 providers。
 * @param hooks - 收尾钩子（带 `appEnv` 的 spec 直接传它）。
 * @returns 装配结果。
 */
export async function bootTwoSided(boot: TwoSidedBoot, hooks?: TwoSidedHooks): Promise<TwoSided> {
  const host = await bootstrapApplication({ providers: boot.createHost() });
  let client: App | undefined;
  if (boot.createClient !== undefined) {
    client = await bootstrapApplication({ providers: boot.createClient(host) });
  }
  const dispose = async (): Promise<void> => {
    await client?.dispose();
    await host.dispose();
  };
  // 自动收：spec 里不用写 try/finally，也不会漏。
  //
  // **有清理链就走清理链**：`appEnv.onCleanup` 在「删临时目录」之前跑，而 `onTestFinished` 在之后
  // （fixture 清理早于它，实测）。顺序反了的话，dispose 的落盘会写回已删除的根，留下
  // `zephyr-spec-*/sessions/…` 残骸。没带 `appEnv` 的 spec（自造根）退回 `onTestFinished`。
  if (hooks?.onCleanup !== undefined) hooks.onCleanup(dispose);
  else onTestFinished(dispose);
  return { host, client, dispose };
}

/** client 侧的 providers 快捷方式：把 unary 与**流式**两个执行面都接到 host 上。 */
export function clientWithTransport(
  host: App,
  extra: readonly ProviderEntry[],
): readonly ProviderEntry[] {
  return [...provideLocalRemote(hostInvokerOf(host), hostStreamOpenerOf(host)), ...extra];
}