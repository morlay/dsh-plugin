// live 会话的写路由：会话内存里追加的事件经四个生命周期事件落到 RDB，`flush` 之后读得到。
//
// 判据是「live 会话 → 存储」这一条链：`SessionStore.create` 建会话、事件追加、flush 屏障之后，持久化读得到。
import { SessionId } from "@morlay/dsh-session/contract";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { startHarness, type Harness } from "../../__tests__/support/host.ts";

async function start(): Promise<Harness> {
  const harness = await startHarness();
  onTestFinished(() => harness.dispose());
  return harness;
}

describe("live 会话的写路由", () => {
  test("会话里追加的事件在 flush 之后落到库里", async () => {
    const harness = await start();
    const session = harness.sessionStore.create(SessionId("live-1"), { meta: { cwd: "/work" } });
    session.append("turn/start", { turn: 1 });
    // 用户消息的 id 是品牌字符串（只在编译期）：用上游的构造器铸，不把字面量断言成那个品牌。
    session.append(
      "user/message",
      createUserMessage({
        content: [{ type: "text", text: "你好" }],
        source: { kind: "user" },
      }),
      { surfaceOp: "append" },
    );
    session.append("turn/end", { turn: 1, reason: { kind: "completed" as const } });

    await harness.sessionStore.flush(session);

    const reader = await harness.app.get(SessionPersistence).open(SessionId("live-1"), "read");
    const events = (await reader.read()).events;
    await reader.close();
    expect(events.map((event) => event.type)).toEqual(["turn/start", "user/message", "turn/end"]);
  });

  test("已落库的 live 会话在新实例里读得到（不是进程内状态）", async () => {
    const harness = await start();
    const session = harness.sessionStore.create(SessionId("live-2"), { meta: { cwd: "/work" } });
    session.append("turn/start", { turn: 1 });
    session.append("turn/end", { turn: 1, reason: { kind: "completed" as const } });
    await harness.sessionStore.flush(session);

    const reopened = await harness.app.get(SessionPersistence).open(SessionId("live-2"), "read");
    const events = (await reopened.read()).events;
    await reopened.close();
    expect(events.map((event) => event.type)).toEqual(["turn/start", "turn/end"]);
  });

  test("多个 live 会话各自 flush 之后都能 stat 到（互不干扰）", async () => {
    const harness = await start();
    const first = harness.sessionStore.create(SessionId("live-3"), { meta: { cwd: "/a" } });
    const second = harness.sessionStore.create(SessionId("live-4"), { meta: { cwd: "/b" } });
    first.append("turn/start", { turn: 1 });
    second.append("turn/start", { turn: 1 });
    await harness.sessionStore.flush(first);
    await harness.sessionStore.flush(second);

    const persistence = harness.app.get(SessionPersistence);
    const a = await persistence.stat(SessionId("live-3"));
    const b = await persistence.stat(SessionId("live-4"));
    expect(a?.header.id).toBe("live-3");
    expect(a?.header.cwd).toBe("/a");
    expect(b?.header.id).toBe("live-4");
    expect(b?.header.cwd).toBe("/b");
  });
});
