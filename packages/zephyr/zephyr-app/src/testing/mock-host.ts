// mock 宿主：wire 那一端的应答表 + 换装行。
//
// 这里替的是**接缝外侧**的东西（真实宿主 / 真实 socket 那一端），不是 `Remote` 的语义：
// `RemoteDefault` 的分派、`whenNamespace`、`faceOf` 包装、`RemoteResult` 封装在用例里都照真跑。
// 所以本文件里没有「实现整个 `Remote` 契约的替身」——那种替身伪造的是内部协议，
// 被测语义一次都不会执行（判据见 `.agents/standards/how-to-verify.md`）。
import { inject, Injectable } from "@morlay/zephyr";
import { RemoteDefault } from "../client/remote/remote.service.ts";
import { mockTransport } from "../client/remote/remote-transport.ts";

/** unary 端点表（`mockTransport` 的第一参）。 */
export type MockHandlers = Parameters<typeof mockTransport>[0];

/** 流式端点表（`mockTransport` 的第二参）。 */
export type MockStreams = Parameters<typeof mockTransport>[1];

/** 换装之后的传输本体（要 `emit` 推帧时用它）。 */
export type MockTransport = ReturnType<typeof mockTransport>;

/**
 * 一份 mock 宿主的应答表。
 *
 * 用例在建 app 之前 `new` 一个，经 `{ provide: MockHost, useValue: host }` 交给装配；
 * {@link MockHostTransport} 在 `onInit` 里把它装到 `RemoteDefault` 上。
 */
@Injectable()
export class MockHost {
  /** 换装之后由 {@link MockHostTransport} 填上（`emit` 推帧、或直接 `invoke` 时用）。 */
  transport?: MockTransport;

  /**
   * @param handlers - unary 端点表。
   * @param streams - 流式端点表（省略时流式调用会明确报错）。
   */
  constructor(
    readonly handlers: MockHandlers,
    readonly streams: MockStreams = {},
  ) {}

  /**
   * 宿主推一帧事件（`api-session/added` 这类频道）。
   * @param channel - 频道名。
   * @param args - 帧载荷。
   */
  emit(channel: string, ...args: unknown[]): void {
    if (this.transport === undefined)
      throw new Error("[mock-host] 换装行还没跑：装配清单里缺 MockHostTransport");
    this.transport.emit(channel, ...args);
  }
}

/**
 * 换装行：把 `RemoteDefault` 的传输换成 {@link MockHost} 给的 mock。
 *
 * **时机**：装配清单的顺序就是激活顺序，把它排在消费方之前——`SessionController` 这类行的 `onInit`
 * 会立刻发首帧请求（拉目录 / 开 `session/control`），换晚了那次请求就走真的 mux 传输去建 socket。
 */
@Injectable()
export class MockHostTransport {
  private readonly remote = inject(RemoteDefault);

  private readonly host = inject(MockHost);

  onInit(): void {
    const transport = mockTransport(this.host.handlers, this.host.streams);
    this.host.transport = transport;
    this.remote.useTransport(transport);
  }
}

/**
 * mock 宿主的默认流表：`session/control` 一条不出帧的空流。
 *
 * 真 `Remote` 上这条流是必需的——`ProjectionsDefault.open` 与 `SessionController.openControl` 都会开它；
 * 缺了不是「用例少喂了帧」，而是「组挂上了、端点却不在」。装配型用例的被测面不是它，给一条静默流即可。
 */
export const controlStreams: MockStreams = {
  // 第二参才是调用方的 `signal`（第一参是 wire 载荷）。
  "session/control": (_payload, signal) => emptyStream(signal),
};

/**
 * 一条**不出帧**、只按 `signal` 收尾的空流（mock 宿主的 `session/control`）。
 *
 * 收尾跟着 signal 走：消费方 `dispose()` 会 abort，这条流才结束；不跟的话用例结束时
 * 会留一条悬着的迭代。
 * @param signal - 调用方给的取消信号。
 * @returns 空流。
 */
export function emptyStream(signal: AbortSignal): AsyncIterable<never> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<never>> => {
        if (!signal.aborted) {
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
        }
        return { done: true, value: undefined };
      },
    }),
  };
}
