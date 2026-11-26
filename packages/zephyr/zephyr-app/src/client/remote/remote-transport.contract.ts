// 传输契约：**所有组的请求都从这里出去**（我们自己的组与上游组同一条传输）。
//
// 分工（两者别混）：
// - `Remote`：**上游组**的注册表适配层（`$mount` / `remote.<ns>` / `whenNamespace`）；
// - `RemoteTransport`：传输本身（`invoke` / `openStream` / 推送订阅），两套装配里都由我们提供。
//
// 为什么转发层注入这个而不是 `Remote`：`Remote` 在 B（dsh 宿主）里是上游那份实现，
// 它没有我们的 `invoke`；而传输是我们自己的，两套形态下语义一致。
import { Injectable } from "@morlay/zephyr";
import type {
  RemoteInvocation,
  RemoteOutcome,
  RemoteStreamFace,
  RemoteTransportFace,
} from "./remote-transport.ts";

/** 一次 remote 请求的传输面（唯一的实现入口）。 */
@Injectable()
export abstract class RemoteTransport {
  /**
   * 调用一个 remote 方法。
   *
   * `signal` 是**取消通道**，不是超时：上游 unary 方法在 descriptor 上声明了 `cancellation` 时，
   * 宿主 handler 会读它的 `aborted`。调用方没给就由面铸一个 `new AbortController().signal`
   * （永不 abort = 不取消）。**不要在这里补超时**——上游没要求，加了会误杀长跑的 unary。
   * @param endpoint - `<组>/<方法>`。
   * @param payload - wire 载荷：`{ args: <命名参数对象> }`。
   * @param signal - 取消信号（可省；省了等于「不取消」）。
   * @returns 宿主的返回值（原样，不包 `RemoteResult`）。
   */
  abstract invoke(endpoint: string, payload: object, signal?: AbortSignal): Promise<unknown>;

  /**
   * 打开一个流式方法。
   * @param endpoint - `<组>/<方法>`。
   * @param payload - wire 载荷：`{ args: … }`。
   * @param signal - 取消信号。
   * @returns 逐帧面。
   */
  abstract openStream(endpoint: string, payload: object, signal: AbortSignal): RemoteStreamFace;

  /**
   * 订阅宿主推送。
   * @param deliver - 收到一帧时调用。
   * @returns 退订函数（实现不支持推送时是空操作）。
   */
  abstract subscribe(deliver: (channel: string, ...args: unknown[]) => void): () => void;

  /**
   * 注册要答复的转发事件。
   * @param handle - 收到一条请求时调用。
   * @returns 退订函数（实现不支持时是空操作）。
   */
  abstract answer(handle: (invocation: RemoteInvocation) => Promise<RemoteOutcome>): () => void;

  /**
   * 换装（测试 / 桌面壳用）：替换底下的传输实现。
   * @param face - 新的传输实现。
   */
  abstract use(face: RemoteTransportFace): void;
}
