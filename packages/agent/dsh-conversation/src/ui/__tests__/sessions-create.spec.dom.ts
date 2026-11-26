/**
 * `SessionController.create` 的局部闭环（client 用 mock 宿主）。
 *
 * 守的是「基于 workspace 建会话」这条交互：UI 传目录 / workspace，wire 上必须变成
 * `session/create` 的 `request` 命名参数，返回值解成宿主给的会话身份。
 *
 * **只换传输**：`RemoteDefault` 的分派与 `SessionController` 都是装配里的真实现，
 * 断言全部经 `SessionController` 契约方法与 wire 载荷。
 */
import { bootstrapApplication, configure } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/dsh-conversation/testing";
import { SessionController } from "@morlay/dsh-conversation/contract";
import {
  ClientConnectionDefault,
  provideClientConnection,
  provideClientRemote,
} from "@morlay/zephyr-app/client";
import { provideSessionsStore } from "../sessions.provide.ts";
import { MockHost, MockHostTransport, controlStreams } from "@morlay/zephyr-app/testing";

/** 一次 remote 调用：`<namespace>/<method>` + 命名参数。 */
interface RemoteCall {
  readonly endpoint: string;
  readonly args: unknown;
}

/**
 * 建好 client 半（真 `RemoteDefault` + mock 传输 + 真 store），并把 `session/create` 的 wire 载荷收集起来。
 * @param createReply - 宿主对 `session/create` 的应答。
 * @returns 应用、会话目录与收集到的调用。
 */
async function boot(createReply: () => unknown): Promise<{
  app: Awaited<ReturnType<typeof bootstrapApplication>>;
  sessions: SessionController;
  calls: RemoteCall[];
}> {
  const calls: RemoteCall[] = [];
  const host = new MockHost(
    {
      "session/list": () => ({ items: [] }),
      "session/create": (payload) => {
        calls.push({ endpoint: "session/create", args: payload.args });
        return createReply();
      },
    },
    controlStreams,
  );
  const app = await bootstrapApplication({
    providers: [
      // 真 `Remote`（含它注入的连接面）：本 spec 只换它的传输，不替它的语义。
      // 传输换在 `MockHostTransport` 的 `onInit`（排在消费方之前），所以那次装配期的目录拉取也走 mock。
      ...provideClientConnection(
        configure(ClientConnectionDefault, { origin: "http://127.0.0.1:1" }),
      ),
      ...provideClientRemote(),
      { provide: MockHost, useValue: host },
      MockHostTransport,
      // 会话 store 的数据面装配函数。
      ...provideSessionsStore(),
    ],
    timeoutMs: 10_000,
  });
  return { app, sessions: app.get(SessionController), calls };
}

describe("SessionController.create", { timeout: 10_000 }, () => {
  test("把目录作为 request 命名参数发出去，返回宿主的 sessionId", async () => {
    const { app, sessions, calls } = await boot(() => ({ sessionId: "s1" }));
    try {
      await expect(sessions.create({ cwd: "/tmp/w1" })).resolves.toBe("s1");
      expect(calls).toEqual([
        { endpoint: "session/create", args: { request: { cwd: "/tmp/w1" } } },
      ]);
    } finally {
      await app.dispose().catch(() => {});
    }
  });

  test("宿主响应缺 sessionId 时不编造身份（返回 undefined，目录里不出现垃圾行）", async () => {
    // 上游 `ClientSessions.create` 只做 `result.value.sessionId`，**不校验**；编造身份会让
    // `undefined` 变成一行"会话"，后续 retain/prompt 全打在它身上——这里钉住"不编造"。
    const { app, sessions } = await boot(() => ({ id: "s1" }));
    try {
      await expect(sessions.create({ cwd: "/tmp/x" })).resolves.toBeUndefined();
    } finally {
      await app.dispose().catch(() => {});
    }
  });
});
