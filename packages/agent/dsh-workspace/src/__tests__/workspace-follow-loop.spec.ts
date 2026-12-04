// workspace 的流式链路（纯 node）：descriptor 里 `mode: 'stream'` 的方法要返回逐帧迭代面，
// 且 `abort` 要透传到传输层。**假 transport** 就够：真 wire 的帧形状由 `mux-seam.spec` 守着。
//
// home 在本包：验的是 `workspace` 组的 wire 面（上游 `dsh-api-workspace-controller` 的 descriptor），
// 那归 workspace 域；框架层不该知道这个业务组（判据见 `packages/zephyr/zephyr-app/.agents/designs/20261124-层能力清单.md`）。
//
// 已知债：换成我们自己 `@RemoteGroup` 契约 + `remoteDescriptorsOf(<Endpoint>)` 编译出的 descriptor 后，
// 这条路径拿不到首帧（见 `packages/zephyr/zephyr/.agents/debts/20261201-自编译descriptor的流式面不出帧.md`）。
import { bootstrapApplication, configure } from "@morlay/zephyr";
import { TYPERT_REMOTE as WORKSPACE_REMOTE } from "@deepseek-ai/dsh-api-workspace-controller/remote";
import { describe, expect, test } from "@morlay/zephyr/testing";
import {
  RemoteDefault,
  ClientConnectionDefault,
  mockTransport,
  provideClientConnection,
  provideClientRemote,
} from "@morlay/zephyr-app/client";
import { within } from "./support/within.ts";
import { streamOf } from "./support/wire.ts";
import { remoteNamespaceOf } from "@morlay/zephyr-app/client/remote";

/** `remote.workspace` 上的那条流（本用例只读它）。 */
interface FollowFace {
  follow(signal?: AbortSignal): AsyncIterable<unknown>;
}

/**
 * `remote.workspace` 上有没有 `follow`。
 * @param value - `remoteNamespaceOf` 的读数。
 * @returns 有它为 `true`。
 */
function isFollowFace(value: unknown): value is FollowFace {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "follow") === "function"
  );
}

describe("workspace follow 流（假 transport）", { timeout: 15_000 }, () => {
  test("descriptor 的流式面逐帧产出，abort 透传到传输层", async () => {
    let hostAborted = false;
    // 宿主侧那条流的 signal 一旦 abort，这个 promise 就 resolve：断言「透传」靠等它，不靠忙等一个标志位
    // （忙等的循环条件在循环体里永远不变，`no-unmodified-loop-condition` 也会红）。
    let onHostAbort: (() => void) | undefined;
    const hostAbort = new Promise<void>((resolve) => {
      onHostAbort = resolve;
    });
    const transport = mockTransport(
      {},
      {
        "workspace/follow": (_payload, signal) => {
          signal.addEventListener(
            "abort",
            () => {
              hostAborted = true;
              onHostAbort?.();
            },
            { once: true },
          );
          return (async function* () {
            yield { type: "baseline", value: { items: [{ workspaceId: "w1" }] } };
            await new Promise<void>((resolve) => {
              signal.addEventListener("abort", () => resolve(), { once: true });
            });
          })();
        },
      },
    );

    const app = await bootstrapApplication({
      providers: [
        ...provideClientConnection(
          configure(ClientConnectionDefault, { origin: "http://127.0.0.1:1" }),
        ),
        ...provideClientRemote(),
      ],
      timeoutMs: 15_000,
    });
    try {
      // `$mount` 是契约成员；`useTransport` 只在**实现类**上（测试换传输的专用口，见
      // `zephyr-app/src/__tests__/remote-client-forwarder.spec.ts` 的同一写法），所以按实现类取。
      // `remote.<组名>` 是按名字回落的面（挂上之后才有）：用 `remoteNamespaceOf` 读、按「有 `follow`」收窄。
      const remote = app.get(RemoteDefault);
      remote.useTransport(transport);
      await remote.$mount(WORKSPACE_REMOTE);

      const controller = new AbortController();
      const face = remoteNamespaceOf(remote, "workspace");
      const source = isFollowFace(face) ? face.follow(controller.signal) : undefined;
      expect(source, "descriptor 里 workspace/follow 是流式方法，面必须存在").toBeDefined();

      // 等第一帧真的到（信号而不是猜时长）。
      const received: unknown[] = [];
      let onFrame: (() => void) | undefined;
      const firstFrame = new Promise<void>((resolve) => {
        onFrame = resolve;
      });
      const reader = (async (): Promise<void> => {
        for await (const frame of streamOf(source, "workspace/follow")) {
          received.push(frame);
          onFrame?.();
        }
      })();
      await within(firstFrame, 1_000, "workspace/follow 的第一帧到达客户端");
      expect(received[0]).toEqual({ type: "baseline", value: { items: [{ workspaceId: "w1" }] } });

      controller.abort();
      await reader;
      await within(hostAbort, 1_000, "abort 透传到传输层");
      expect(hostAborted, "abort 没透传，宿主那条流就会永远挂着").toBe(true);
    } finally {
      await app.dispose().catch(() => {});
    }
  });
});
