// 浏览器半的门控闭环：三个动作经**上游四个 remote**（session/create · fork · prompt ·
// workspace/archiveSession）落地；动作成功后重建该会话的窗口（不整页重载），撤回把草稿回填 composer
// 并把视口送回底部；失败返回 false 且不阻塞下一次；上一次未落定时不重复提交。
//
// 判据只认「哪一跳带什么」：替身是**既有那份** remote 面（多了 create / prompt / archive 三个方法），不另造。
import { bootstrapApplication } from "@morlay/zephyr";
import { SessionController } from "@morlay/dsh-conversation/contract";
import { Locale, Remote } from "@morlay/zephyr-app/client";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { vi } from "vitest";
import { SessionEditorStore } from "../session-editor.store.ts";

interface Invocation {
  endpoint: string;
  args: Readonly<Record<string, unknown>>;
}

interface FakeRemote {
  readonly remote: unknown;
  readonly calls: Invocation[];
}

// 假 remote：三个动作要走的那四条面，逐条记录调用。
function fakeRemote(options: { forkFails?: boolean; archiveFails?: boolean } = {}): FakeRemote {
  const calls: Invocation[] = [];
  const record = (endpoint: string, args: Readonly<Record<string, unknown>>): void => {
    calls.push({ endpoint, args });
  };
  const ok = (value: unknown): unknown => ({ ok: true, value });
  const failed = (message: string): unknown => ({ ok: false, error: { message } });
  const remote = {
    session: {
      create: async (request: Readonly<Record<string, unknown>>) => {
        record("session/create", request);
        return ok({ sessionId: "child-created" });
      },
      fork: async (request: Readonly<Record<string, unknown>>) => {
        record("session/fork", request);
        return options.forkFails === true ? failed("分叉失败") : ok({ sessionId: "child-forked" });
      },
      prompt: async (request: Readonly<Record<string, unknown>>) => {
        record("session/prompt", request);
        return ok({ accepted: true });
      },
    },
    workspace: {
      archiveSession: async (request: Readonly<Record<string, unknown>>) => {
        record("workspace/archiveSession", request);
        return options.archiveFails === true ? failed("归档失败") : ok({ archivedSessionIds: [] });
      },
    },
  };
  return { remote, calls };
}

// 假会话目录：binding 给 resync 入口，refresh 记次数，scope 给输入面。
function fakeSessions(options: { resync?: boolean } = {}): {
  sessions: unknown;
  drafts: string[];
  counts: { refreshes: number; resyncs: number };
} {
  const drafts: string[] = [];
  const counts = { refreshes: 0, resyncs: 0 };
  const withResync = options.resync ?? true;
  const sessions = {
    binding: () => ({
      session: withResync
        ? {
            resync: async () => {
              counts.resyncs += 1;
            },
          }
        : {},
    }),
    scope: () => ({
      get: () => ({ input: { for: () => ({ setDraft: (draft: string) => drafts.push(draft) }) } }),
    }),
    refresh: async () => {
      counts.refreshes += 1;
    },
  };
  return { sessions, drafts, counts };
}

const localeStub = {
  register: () => () => {},
  bind: () => () => "",
  getSnapshot: () => ({}),
  subscribe: () => () => {},
};

async function storeWith(
  remote: unknown,
  sessions: unknown,
): Promise<{ store: SessionEditorStore; dispose: () => Promise<void> }> {
  const app = await bootstrapApplication({
    providers: [
      { provide: Remote, useValue: remote },
      { provide: SessionController, useValue: sessions },
      { provide: Locale, useValue: localeStub },
      SessionEditorStore,
    ],
    timeoutMs: 8_000,
  });
  return { store: app.get(SessionEditorStore), dispose: () => app.dispose() };
}

// 一条用户消息的内容（重试要重放的就是它）。
const content = [{ type: "text", text: "hello" }] as never;

// 铸出来的 prompt 去重键：形状是 UUID，且每次都不一样。
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

// 撤回的草稿是多块按空行拼回的：换行符用常量写明，别在断言里藏转义。
const NL = String.fromCharCode(10);
const DRAFT = ["第一块", "第二块"].join(NL + NL);

describe("SessionEditorStore 的动作闭环", () => {
  test("retry 走三跳：从该轮之前 fork、重放这条输入、归档源会话", async () => {
    const { sessions, counts } = fakeSessions();
    const { remote, calls } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    try {
      // turnStartSeq = 6 -> atSeq = 5（含切点，落在上一轮的 turn/end 上）。
      expect(await store.faceOf("s1").retry(6, content)).toBe(true);
      expect(calls.map((call) => call.endpoint)).toEqual([
        "session/fork",
        "session/prompt",
        "workspace/archiveSession",
      ]);
      expect(calls[0]?.args).toEqual({ sessionId: "s1", atSeq: 5 });
      expect(calls[1]?.args).toMatchObject({ sessionId: "child-forked", mode: "queue" });
      expect(calls[1]?.args["content"]).toEqual([{ type: "text", text: "hello" }]);
      expect(calls[2]?.args).toEqual({ sessionId: "s1" });
      expect(counts.resyncs).toBe(1);
      expect(counts.refreshes).toBe(0);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      await dispose();
    }
  });

  test("首轮（turn/start 就是 seq 0）走 create：空前缀 = 全新会话", async () => {
    const { sessions } = fakeSessions();
    const { remote, calls } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").retry(0, content)).toBe(true);
      expect(calls[0]).toEqual({ endpoint: "session/create", args: {} });
      expect(calls[1]?.args).toMatchObject({ sessionId: "child-created" });
    } finally {
      await dispose();
    }
  });

  test("每条 prompt 的 requestId 各铸一个（不重用：上游按它去重）", async () => {
    const { sessions } = fakeSessions();
    const { remote, calls } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").retry(6, content)).toBe(true);
      expect(await store.faceOf("s1").retry(12, content)).toBe(true);
      const minted = calls
        .filter((call) => call.endpoint === "session/prompt")
        .map((call) => String(call.args["requestId"]));
      expect(minted).toHaveLength(2);
      expect(minted.every((id) => UUID.test(id))).toBe(true);
      expect(new Set(minted).size).toBe(2);
    } finally {
      await dispose();
    }
  });

  test("recall 同形，重放的是草稿，并回填该消息的全部文本块", async () => {
    const { sessions, drafts } = fakeSessions();
    const { remote, calls } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").recall(["第一块", "第二块"], 6)).toBe(true);
      expect(calls[0]?.args).toEqual({ sessionId: "s1", atSeq: 5 });
      expect(calls[1]?.args["content"]).toEqual([{ type: "text", text: DRAFT }]);
      expect(drafts).toEqual([DRAFT]);
    } finally {
      await dispose();
    }
  });

  test("归档失败仍是生效（部分成功，不回滚子会话）", async () => {
    const { sessions } = fakeSessions();
    const { remote } = fakeRemote({ archiveFails: true });
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").retry(6, content)).toBe(true);
    } finally {
      await dispose();
    }
  });

  test("派生失败返回 false 且不阻塞下一次操作", async () => {
    let failing = true;
    const { sessions } = fakeSessions();
    const calls: string[] = [];
    const remote = {
      session: {
        create: async () => ({ ok: true, value: { sessionId: "child" } }),
        fork: async () => {
          calls.push("fork");
          return failing ? { ok: false, error: { message: "分叉失败" } } : { ok: true, value: { sessionId: "child" } };
        },
        prompt: async () => ({ ok: true, value: { accepted: true } }),
      },
      workspace: { archiveSession: async () => ({ ok: true, value: {} }) },
    };
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      const face = store.faceOf("s1");
      expect(await face.retry(6, content)).toBe(false);
      failing = false;
      expect(await face.retry(6, content)).toBe(true);
      expect(calls).toHaveLength(2);
    } finally {
      await dispose();
    }
  });

  test("上一次操作未落定时不重复提交", async () => {
    const gate = Promise.withResolvers<void>();
    const { sessions } = fakeSessions();
    const calls: string[] = [];
    const remote = {
      session: {
        create: async () => ({ ok: true, value: { sessionId: "child" } }),
        fork: async () => {
          calls.push("fork");
          await gate.promise;
          return { ok: true, value: { sessionId: "child" } };
        },
        prompt: async () => ({ ok: true, value: { accepted: true } }),
      },
      workspace: { archiveSession: async () => ({ ok: true, value: {} }) },
    };
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      const face = store.faceOf("s1");
      const first = face.retry(6, content);
      expect(await face.recall(["hello"], 6)).toBe(false);
      gate.resolve();
      expect(await first).toBe(true);
      expect(calls).toHaveLength(1);
    } finally {
      await dispose();
    }
  });

  test("fork 单跳：直接调上游 session/fork，成功后重建窗口", async () => {
    const { sessions, counts } = fakeSessions();
    const { remote, calls } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").fork(8)).toBe(true);
      expect(calls).toEqual([{ endpoint: "session/fork", args: { sessionId: "s1", atSeq: 8 } }]);
      expect(counts.resyncs).toBe(1);
    } finally {
      await dispose();
    }
  });

  test("同一个会话复用同一个动作面", async () => {
    const { sessions } = fakeSessions();
    const { remote } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(store.faceOf("s1")).toBe(store.faceOf("s1"));
      expect(store.faceOf("s1")).not.toBe(store.faceOf("s2"));
    } finally {
      await dispose();
    }
  });

  test("recall 成功后把会话滚动容器送回底部", async () => {
    const { sessions } = fakeSessions();
    const { remote } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    const port = document.createElement("div");
    port.setAttribute("data-conversation-scroll", "");
    Object.defineProperty(port, "scrollHeight", { value: 640, configurable: true });
    document.body.append(port);
    try {
      expect(await store.faceOf("s1").recall(["hello"], 6)).toBe(true);
      await vi.waitFor(() => {
        expect(port.scrollTop).toBe(640);
      });
    } finally {
      await dispose();
    }
  });
});
