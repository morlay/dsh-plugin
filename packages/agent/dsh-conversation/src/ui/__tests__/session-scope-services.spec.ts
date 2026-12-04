// 会话 scope 的**读面**：上游 `sessions.scope(id)` 拿到的 ctx 必须能读到兄弟行发布的服务。
//
// 上游 `ui-conversation` 的两处消费都走这条路：
//   - `QueueDock` 的 `inject`：`actx.get('conversation')`，读不到就抛
//     `queue dock: conversation service unavailable`；
//   - `scopedConversation(sessions, id)`：同一个 `scope(id).get('conversation')`。
//
// 这个 ctx 是上游 `createScope()` 建的**真 cordis ctx**（`fiber.ctx.extend(…)`），而兄弟行的服务名
// 在我们的名字表里——所以 `scope()` 是唯一能补齐的地方，本 spec 就钉这一条。
import {
  without,
  bootstrapApplication,
  configure,
  Injectable,
  type App,
  type Context,
} from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import {
  ClientConnectionDefault,
  provideClientConnection,
  provideClientRemote,
} from "@morlay/zephyr-app/client";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { SessionEndpointClient } from "@morlay/dsh-session/ui";
import { describe, expect, test } from "@morlay/dsh-conversation/testing";
import { SessionController } from "@morlay/dsh-conversation/contract";
import { provideSessionsStore } from "../sessions.provide.ts";
import { MockHost, MockHostTransport, emptyStream } from "@morlay/zephyr-app/testing";
import { methodOf } from "./support/private-face.ts";

/** 一行目录（上游 `session/list` 的 `{ items }`，必需字段齐全）。 */
const ROWS = {
  items: [
    {
      sessionId: "s1",
      running: false,
      blank: false,
      agentAvailable: true,
      updatedAt: 0,
      retainedBy: {},
    },
  ],
};

/** 目录面替身：本 spec 的被测面是 scope 读面，不是列表拉取。 */
@Injectable()
class FakeSessionRemote {
  /** `session/control`：本 spec 断的不是这条流，给一条只随 abort 收尾的空流。 */
  control(signal: AbortSignal): AsyncIterable<never> {
    return emptyStream(signal);
  }
  async list(): Promise<unknown> {
    return ROWS;
  }

  async create(): Promise<unknown> {
    return { sessionId: "s1" };
  }

  async readPage(): Promise<unknown> {
    return { records: [], hasMore: false };
  }
}

/** 兄弟行：像 `ui-conversation` 那样按名字发布自己的服务（`ctx.provide('conversation', …)`）。 */
const conversationRow = {
  name: "fake-conversation-row",
  apply: (ctx: { provide(name: string, value: unknown): void }): void => {
    ctx.provide("conversation", { send: async (): Promise<void> => {} });
  },
};

/** 把那条兄弟行挂进装配。 */
@Injectable()
class ConversationRow extends fromCordis(conversationRow) {
  async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx);
  }
}


/**
 * 起装配并物化一个会话 scope。
 * @returns 应用与契约实例。
 */
async function boot(): Promise<{ app: App; sessions: SessionController }> {
  const app = await bootstrapApplication({
    providers: [
      { provide: SessionEndpointClient, useFactory: () => new FakeSessionRemote() },
      // `sessions` 行要 `Remote`（转发面与 `$on`）：真的 `RemoteDefault` + 只换传输（本 spec 不走 wire）。
      // `session` 那组没人 `$mount`（目录面是替身），于是 `remote.session` 真的是 `undefined`——
      // 这正好钉住"会话组没挂上"时上游那一路不炸（`?` / 存在性判断）。
      ...provideClientConnection(
        configure(ClientConnectionDefault, { origin: "http://127.0.0.1:1" }),
      ),
      ...provideClientRemote(),
      { provide: MockHost, useValue: new MockHost({}) },
      MockHostTransport,
      ConversationRow,
      ...provideSessionsStore(without(SessionEndpointClient)),
    ],
    timeoutMs: 20_000,
  });
  const sessions = app.get(SessionController);
  await sessions.refresh();
  // 上游 `binding()` / `scope()` 读的是已物化的 scope：先 retain。
  sessions.retain(SessionId("s1"), { source: "gateway" });
  return { app, sessions };
}

describe("会话 scope 的读面", () => {
  test("兄弟行按名字发布的服务在 `scope(id).get()` 里读得到", { timeout: 20_000 }, async () => {
    const { app, sessions } = await boot();
    try {
      const scope = sessions.scope(SessionId("s1"));
      if (scope === undefined) throw new Error("retain 之后必须有 scope");
      // scope 就是上游 `createScope()` 建的那颗 cordis ctx：按名字读服务是 `get`（缺它就抛）。
      const get = methodOf(scope, "get", "会话 scope 的 ctx");
      expect(
        Reflect.apply(get, scope, ["conversation"]),
        "queue dock / scopedConversation 读的就是这个名字",
      ).toBeDefined();
    } finally {
      await app.dispose().catch(() => {});
    }
  });

  test(
    "契约实例就是装配里那一个（`app.get` 与 scope 的持有者是同一份）",
    { timeout: 20_000 },
    async () => {
      const { app, sessions } = await boot();
      try {
        expect(app.get(SessionController), "同一份目录只有一个实例").toBe(sessions);
      } finally {
        await app.dispose().catch(() => {});
      }
    },
  );

  test(
    "补读面之后 scope 身份不丢（`scopeOf` 仍认得出这是哪个会话）",
    { timeout: 20_000 },
    async () => {
      const { app, sessions } = await boot();
      try {
        const scope = sessions.scope(SessionId("s1"));
        if (scope === undefined) throw new Error("retain 之后必须有 scope");
        // `scopeOf` 的入参就是上游那类 ctx（scope 就是它）：签名照上游声明，不需要收窄。
        const id = sessions.scopeOf(scope);
        expect(String(id), "scope ctx 上的会话身份要透传").toBe("s1");
      } finally {
        await app.dispose().catch(() => {});
      }
    },
  );
});
