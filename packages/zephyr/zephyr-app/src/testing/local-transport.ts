// 进程内传输：`RemoteTransport` 的宿主执行面是**另一个装配**的两个执行面（`call` / `openStream`）。
//
// 与 `LocalRemote` 的分工：那个实现 `Remote`（上游组的注册表适配 + `remote.<ns>` 名字发布），
// 这个实现 `RemoteTransport`（所有组的请求从这里出去）。两套装配里都由我们提供，语义一致。
import { Injectable, type ProviderEntry } from "@morlay/zephyr";
import { RemoteTransport } from "../client/remote/remote-transport.contract.ts";
import type {
  RemoteInvocation,
  RemoteOutcome,
  RemoteStreamFace,
  RemoteTransportFace,
} from "../client/remote/remote-transport.ts";
import type { LocalRemoteFaces, StreamOpener } from "./local-remote.ts";

/**
 * 一个执行面 → 一个传输面。
 * @param faces - host 装配的两个执行面。
 * @returns `RemoteTransportFace`。
 */
function faceOf(faces: LocalRemoteFaces): RemoteTransportFace {
  const openStream: StreamOpener | undefined = faces.openStream;
  return {
    invoke: async (endpoint, payload, signal) =>
      await faces.call(endpoint, argsOf(payload), signal),
    openStream: (endpoint, payload, signal): RemoteStreamFace => {
      if (openStream === undefined) throw new Error(`[transport] ${endpoint} 没有接流式执行面`);
      const source = openStream(endpoint, argsOf(payload), signal);
      return Object.assign(source, { send: () => undefined, end: () => undefined });
    },
  };
}

/**
 * 取 wire 载荷里的命名参数（`{ args }`）。
 * @param payload - wire 载荷。
 * @returns 命名参数对象。
 */
function argsOf(payload: object): Readonly<Record<string, unknown>> {
  const args = (payload as { readonly args?: unknown }).args;
  return typeof args === "object" && args !== null
    ? (args as Readonly<Record<string, unknown>>)
    : {};
}

/** 进程内传输（测试 / 无 wire 的装配用）。 */
@Injectable()
export class LocalTransportDefault extends RemoteTransport {
  private face: RemoteTransportFace;

  /**
   * @param faces - host 装配的两个执行面（`call` 必给）。
   */
  constructor(faces: LocalRemoteFaces) {
    super();
    this.face = faceOf(faces);
  }

  use(face: RemoteTransportFace): void {
    this.face = face;
  }

  async invoke(endpoint: string, payload: object, signal?: AbortSignal): Promise<unknown> {
    return await this.face.invoke(endpoint, payload, signal);
  }

  openStream(endpoint: string, payload: object, signal: AbortSignal): RemoteStreamFace {
    return this.face.openStream(endpoint, payload, signal);
  }

  subscribe(deliver: (channel: string, ...args: unknown[]) => void): () => void {
    return this.face.subscribe?.(deliver) ?? (() => undefined);
  }

  answer(handle: (invocation: RemoteInvocation) => Promise<RemoteOutcome>): () => void {
    return this.face.answer?.(handle) ?? (() => undefined);
  }
}

/**
 * 传输行（进程内）：与 `provideLocalRemote` 一起装。
 * @param faces - host 装配的两个执行面。
 * @returns providers 清单。
 */
export function provideLocalTransport(faces: LocalRemoteFaces): readonly ProviderEntry[] {
  return [{ provide: LocalTransportDefault, config: faces }] as readonly ProviderEntry[];
}
