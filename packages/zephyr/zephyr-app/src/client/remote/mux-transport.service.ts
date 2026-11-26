// 生产传输：上游 mux（`/api/remote.mux`）上的 `invoke` / `openStream`。
//
// 它是 `RemoteTransport` 契约的唯一生产实现；`Remote`（上游组注册表）与 `@RemoteClient`（我们的组转发）
// 都注入这一行——两套装配里都由我们提供，所以语义一致。
import { inject, Injectable, provide } from "@morlay/zephyr";
import { ClientConnection } from "@morlay/zephyr-app/contract";
import { RemoteTransport } from "./remote-transport.contract.ts";
import {
  muxTransport,
  type RemoteInvocation,
  type RemoteOutcome,
  type RemoteStreamFace,
  type RemoteTransportFace,
} from "./remote-transport.ts";

/** mux 传输：连接由 `ClientConnection` 给，底层实现可换装（`use`）。 */
@Injectable()
export class MuxTransportDefault extends RemoteTransport {
  /** 连接：只在真正发请求时读（字段初始化时它还是占位符）。 */
  private readonly connection = inject(ClientConnection);

  private face: RemoteTransportFace = muxTransport(() => this.connection);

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

/** 传输行（生产）：`Remote` 与我们的组转发都消费它。 */
export const provideRemoteTransport = provide([MuxTransportDefault]);
