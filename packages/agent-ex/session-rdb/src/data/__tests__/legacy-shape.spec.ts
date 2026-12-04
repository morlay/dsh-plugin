import { dataFieldOf, describe, expect, storedEventOf, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { SessionSeq } from "@morlay/dsh-session/contract";
import type { SessionEvent } from "@morlay/dsh-session/contract";
import { ToolCallId } from "@morlay/dsh-agent/server";
import { createMessage, createToolResultMessage } from "@morlay/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionPersistenceRdb as SessionPersistenceSqlite } from "@morlay/session-rdb";
import { meta } from "@morlay/dsh-session/testing";
import { needsShapeAdoption, normalizeToCurrentShape } from "@morlay/session-rdb";
import { createCtx, mountOnto } from "../../__tests__/support/base.ts";
import { persistenceOf } from "../../__tests__/support/impl.ts";
import { recordView } from "../record.ts";

// 旧代消息形状的读取：迁移链是**严格**的——它拒绝既有库里那批退役形状
// （`request/header.header.system`、自造事件类型、inbox 的旧拼接形状），于是这些会话落到回退视图
// （adopt）。回退视图因此必须自己把形状归一到当前格式，否则它们全部打不开。
//
// 另一类更隐蔽：版本号不足以决定走哪条路——库里存在「v4 标记 + 旧代形状」的会话，读之前要按内容再判一次。

/**
 * 事件的 `type` 是不是某个字符串：自造事件（`session-mode/selected`）不在上游事件表的联合里，
 * 而这条判据要的正是「按字符串找」。参数按 `string` 收，联合类型因此能直接传进来（不用转换、不用断言）。
 * @param event - 任意带 `type` 的信封。
 * @param type - 要比的事件类型文本。
 * @returns 是否相等。
 */
function typeIs(event: { readonly type: string }, type: string): boolean {
  return event.type === type;
}

async function freshDbPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dsh-legacy-shape-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "sessions.sqlite");
}

// `load` 的返回就是实现自己的那份（不另抄一份窄形状：抄了就得断言，而且两者会各自漂）。
type LoadedLog = Awaited<ReturnType<SessionPersistenceSqlite["load"]>>;

async function openHarness(path: string): Promise<{
  persistence: SessionPersistenceSqlite;
  load: (id: string) => Promise<LoadedLog>;
  dispose: () => Promise<void>;
}> {
  const ctx = createCtx();
  const fiber = await mountOnto(ctx, { config: { type: "sqlite", path } });
  // 表在 init 里建：先让 ready 落定，再允许直接 SQL 插入旧形状的行。
  const persistence = persistenceOf(ctx.sessionPersistence);
  await persistence.list();
  return {
    persistence,
    load: (id) => persistence.load(id),
    dispose: () => fiber.dispose(),
  };
}

// 一条当前形状的日志：写路径正常落库，随后用 SQL 把两处消息形状改回旧代。
function currentShapeLog(): SessionEvent[] {
  const callId = ToolCallId("call-1");
  return [
    { type: "turn/start", seq: SessionSeq(0), time: 1, data: { turn: 1 } },
    {
      type: "system/message",
      seq: SessionSeq(1),
      time: 2,
      data: {
        turn: 1,
        step: 1,
        message: createMessage({
          role: "system",
          content: [{ type: "text", text: "你是助手" }],
          source: { kind: "system-prompt" },
        }),
      },
      surfaceOp: "append",
    },
    {
      type: "user/message",
      seq: SessionSeq(2),
      time: 3,
      data: createUserMessage({
        content: [{ type: "text", text: "hi" }],
        source: { kind: "user" },
      }),
      surfaceOp: "append",
    },
    {
      type: "tool/result",
      seq: SessionSeq(3),
      time: 4,
      data: {
        turn: 1,
        step: 1,
        message: createToolResultMessage({
          callId,
          content: [{ type: "text", text: "42" }],
          isError: false,
        }),
      },
      surfaceOp: "append",
    },
  ].map(storedEventOf);
}

// 把已落库的两条消息改回旧代形状（`source: plugin` 的 system、user 角色的 tool-result）。
function rewriteToLegacyShapes(path: string, id: string): void {
  const db = new DatabaseSync(path);
  try {
    const sequence = (seq: number): string =>
      `(SELECT f_event_id FROM t_session_events WHERE f_session_id = '${id}' AND f_sequence = ${String(seq)})`;
    db.prepare(`UPDATE t_events SET f_data = ? WHERE f_event_id = ${sequence(1)}`).run(
      JSON.stringify({
        turn: 1,
        step: 1,
        message: {
          id: "m-system",
          role: "system",
          content: [{ type: "text", text: "你是助手" }],
          source: { kind: "plugin", plugin: "@deepseek-ai/dsh-system-prompt" },
        },
      }),
    );
    db.prepare(`UPDATE t_events SET f_data = ? WHERE f_event_id = ${sequence(3)}`).run(
      JSON.stringify({
        turn: 1,
        step: 1,
        message: {
          id: "m-tool",
          role: "user",
          content: [
            {
              type: "tool-result",
              toolCallId: "call-1",
              content: [{ type: "text", text: "42" }],
              isError: false,
            },
          ],
          source: { kind: "tool", callId: "call-1" },
        },
      }),
    );
  } finally {
    db.close();
  }
}

describe("旧代消息形状的读取", () => {
  test("normalizes the retired shapes in place", () => {
    const events = [
      {
        type: "system/message",
        seq: SessionSeq(1),
        time: 1,
        data: {
          turn: 1,
          step: 1,
          message: { source: { kind: "plugin", plugin: "@deepseek-ai/dsh-system-prompt" } },
        },
      },
      {
        type: "tool/result",
        seq: SessionSeq(2),
        time: 2,
        data: {
          turn: 1,
          step: 1,
          message: {
            role: "user",
            content: [{ type: "tool-result", toolCallId: "call-1", content: [], isError: true }],
            source: { kind: "tool", callId: "call-1" },
          },
        },
      },
      { type: "session-branch/version", seq: SessionSeq(3), time: 3, data: { version: 1 } },
      { type: "turn/start", seq: SessionSeq(4), time: 4, data: { turn: 1 } },
    ].map(storedEventOf);

    normalizeToCurrentShape(events);

    // 读的是**归一后**的那几格（按字段名读，不假定类型标签）：`message` 是盘上 JSON 里的对象。
    const messageOf = (event: SessionEvent): Record<string, unknown> | undefined =>
      recordView(dataFieldOf(event, "message"));
    expect(messageOf(events[0]!)?.["source"]).toEqual({ kind: "system-prompt" });
    expect(messageOf(events[1]!)).toMatchObject({
      role: "tool",
      toolCallId: "call-1",
      content: [],
      isError: true,
    });
    expect(events[2]!.ignorable).toBe(true);
    // 已知的当前形状不动。
    expect(events[3]!.ignorable).toBeUndefined();
  });

  test("marks our own event types ignorable, whoever wrote them (retired or current)", () => {
    // 上游的已知类型表由上游仓库的声明生成，我们自造的类型按构造就在它之外——读路径因此统一补
    // `ignorable: true`（真回归：`session-mode/selected` 漏登记时整个会话打不开）。
    const events = [
      { type: "session-mode/selected", seq: SessionSeq(0), time: 0, data: { sessionMode: "chat" } },
      { type: "agent-preset/selected", seq: SessionSeq(1), time: 1, data: { agentPreset: "chat" } },
    ].map(storedEventOf);

    normalizeToCurrentShape(events);

    expect(events[0]!.ignorable).toBe(true);
    // 上游已知的类型不动：它是必需事件，不该被当作可忽略的。
    expect(events[1]!.ignorable).toBeUndefined();
    expect(
      needsShapeAdoption(
        [{ type: "session-mode/selected", seq: SessionSeq(0), time: 0, data: {} }].map(
          storedEventOf,
        ),
      ),
    ).toBe(true);
  });

  test("flags only the retired own event types and the old message shapes", () => {
    expect(
      needsShapeAdoption(
        [{ type: "session-branch/version", seq: SessionSeq(0), time: 0, data: {} }].map(
          storedEventOf,
        ),
      ),
    ).toBe(true);
    expect(
      needsShapeAdoption(
        [
          {
            type: "system/message",
            seq: SessionSeq(0),
            time: 0,
            data: { message: { source: { kind: "system-prompt" } } },
          },
        ].map(storedEventOf),
      ),
    ).toBe(false);
    // 未知的**别家**类型不是「旧形状」：它们保持 fail loud（那可能是更新版本的 harness 写的）。
    expect(
      needsShapeAdoption(
        [{ type: "some-future/event", seq: SessionSeq(0), time: 0, data: {} }].map(storedEventOf),
      ),
    ).toBe(false);
  });

  test("loads a v3 session whose events carry the retired shapes", async () => {
    const path = await freshDbPath();
    const { persistence, load, dispose } = await openHarness(path);
    try {
      await persistence.createAndAppend(meta("legacy-v3"), currentShapeLog());
      rewriteToLegacyShapes(path, "legacy-v3");

      const { events } = await load("legacy-v3");
      const system = events.find((event) => event.type === "system/message");
      expect(system?.data.message?.source?.kind).toBe("system-prompt");
      const tool = events.find((event) => event.type === "tool/result");
      expect(tool?.data.message?.role).toBe("tool");
    } finally {
      await dispose();
    }
  });

  test("loads a session carrying our own current event type (session-mode/selected)", async () => {
    // 上游的持久化校验只放行「已知类型」或「带可忽略信封的未知类型」，而我们自造的类型按构造就在已知表之外：
    // 会话里一旦有它，读路径必须先把信封补上（真回归：漏登记时整个会话打不开）。
    const path = await freshDbPath();
    const { persistence, load, dispose } = await openHarness(path);
    try {
      await persistence.createAndAppend(
        meta("own-current-event"),
        [
          ...currentShapeLog(),
          {
            type: "session-mode/selected",
            seq: SessionSeq(4),
            time: 5,
            data: { sessionMode: "chat" },
          },
        ].map(storedEventOf),
      );

      const { events } = await load("own-current-event");

      // 自造类型（`session-mode/selected`）按构造不在上游事件表里，所以按**字符串**找：
      // 这个用例要证的正是「不在表里的自造事件也补了信封」。
      const selected = events.find((event) => typeIs(event, "session-mode/selected"));
      expect(selected).toBeDefined();
      expect(selected!.ignorable).toBe(true);
    } finally {
      await dispose();
    }
  });

  test("loads a current-version session whose events are still the retired shapes", async () => {
    // 写路径曾把回退视图的结果以当前版本号落库——版本号不可信，按内容判。
    const path = await freshDbPath();
    const { persistence, load, dispose } = await openHarness(path);
    try {
      await persistence.createAndAppend(meta("mislabeled-v4"), currentShapeLog());
      rewriteToLegacyShapes(path, "mislabeled-v4");

      const { events } = await load("mislabeled-v4");

      expect(events).toHaveLength(currentShapeLog().length);
      const system = events.find((event) => event.type === "system/message");
      expect(system?.data.message?.source?.kind).toBe("system-prompt");
    } finally {
      await dispose();
    }
  });
});
