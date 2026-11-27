// 浏览器半的门控闭环：三个动作经**上游四个 remote**（session/create · fork · prompt ·
// workspace/archiveSession）落地；动作成功后重建该会话的窗口（不整页重载），撤回把草稿回填 composer
// 并把视口送回底部；失败返回 false 且不阻塞下一次；上一次未落定时不重复提交。
//
// 判据只认「哪一跳带什么」：替身是**既有那份** remote 面（多了 create / prompt / archive 三个方法），不另造。
import { bootstrapApplication } from "@morlay/zephyr";
import { SessionController, UiWorkspace } from "@morlay/dsh-conversation/contract";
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
//
// 子会话 id 可选：持久草稿位按 `<前缀>.<sessionId>` 分格，用例之间靠**换输入**隔离（不清全局 storage —
// 清全局会把别人的状态一起清掉，还掩盖它们的问题）。
function fakeRemote(options: {
  forkFails?: boolean;
  archiveFails?: boolean;
  childForked?: string;
  childCreated?: string;
} = {}): FakeRemote {
  const forkChild = options.childForked ?? "child-forked";
  const createChild = options.childCreated ?? "child-created";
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
        return ok({ sessionId: createChild });
      },
      fork: async (request: Readonly<Record<string, unknown>>) => {
        record("session/fork", request);
        return options.forkFails === true ? failed("分叉失败") : ok({ sessionId: forkChild });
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

// 假会话目录：`scope(id)` **按 id 分桶**——回填落到哪个会话是可观测的（不分桶时父/子写同一格，
// 「回填到父会话」这种错就看不见）。
//
// `unresolvable` 里的 id 解析不到（刚派生的子会话还没被客户端 retain）；
// `faceless` 里的 id 作用域在、但输入面没挂上。两者都不是「静默跳过」的理由，判据分开验。
function fakeSessions(options: { unresolvable?: readonly string[]; faceless?: readonly string[] } = {}): {
  sessions: unknown;
  drafts: Array<{ sessionId: string; text: string }>;
} {
  const drafts: Array<{ sessionId: string; text: string }> = [];
  const unresolvable = new Set(options.unresolvable ?? []);
  const faceless = new Set(options.faceless ?? []);
  const sessions = {
    scope: (id: string) => {
      if (unresolvable.has(id)) return undefined;
      if (faceless.has(id)) return { get: () => undefined };
      return {
        get: (name: string) =>
          name === "conversation"
            ? { input: { for: () => ({ setDraft: (text: string) => drafts.push({ sessionId: id, text }) }) } }
            : undefined,
      };
    },
  };
  return { sessions, drafts };
}

// 目标会话的**持久草稿位**：上游 `dsh.conversation.<sessionId>`（`readConversationDraft` 的读法）。
const PERSIST = "dsh.conversation.";
// `draft` 是上游的 `DraftInput`（纯文本或语义快照）——判据只认写进去的那份是什么。
const persisted = (
  sessionId: string,
): { draft?: unknown; view?: unknown; viewRequest?: unknown } | null => {
  const raw = localStorage.getItem(PERSIST + sessionId);
  return raw === null ? null : (JSON.parse(raw) as { draft?: unknown; view?: unknown; viewRequest?: unknown });
};

const localeStub = {
  register: () => () => {},
  bind: () => () => "",
  getSnapshot: () => ({}),
  subscribe: () => () => {},
};

// 派生之后切到哪个会话（`uiWorkspace.openSession` 的入参）。
const opened: string[] = [];

async function storeWith(
  remote: unknown,
  sessions: unknown,
): Promise<{ store: SessionEditorStore; dispose: () => Promise<void> }> {
  opened.length = 0;
  const app = await bootstrapApplication({
    providers: [
      { provide: Remote, useValue: remote },
      { provide: SessionController, useValue: sessions },
      {
        provide: UiWorkspace,
        useValue: {
          openSession: (target: unknown) => {
            opened.push(String(target));
          },
        },
      },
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
    const child = "retry-child";
    const { sessions, drafts } = fakeSessions();
    const { remote, calls } = fakeRemote({ childForked: child });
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
      expect(calls[1]?.args).toMatchObject({ sessionId: child, mode: "queue" });
      expect(calls[1]?.args["content"]).toEqual([{ type: "text", text: "hello" }]);
      expect(calls[2]?.args).toEqual({ sessionId: "s1" });
      // 派生之后切到**子**会话（不是被派生的那个），也不再整页重载。
      expect(opened).toEqual([child]);
      expect(reload).not.toHaveBeenCalled();
      // 重试**不回填**草稿：回填只有撤回那一支（三条动作过同一个派生体，判据各留一条）。
      expect(drafts).toEqual([]);
      expect(persisted("s1")).toBeNull();
      expect(persisted(child)).toBeNull();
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

  test("recall：派生 + 把原文放回输入框（**不重放** —— 重放会变成「原文 + 改后」两条）", async () => {
    const child = "recall-child";
    const { sessions, drafts } = fakeSessions();
    const { remote, calls } = fakeRemote({ childForked: child });
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").recall(["第一块", "第二块"], 6)).toBe(true);
      expect(calls[0]?.args).toEqual({ sessionId: "s1", atSeq: 5 });
      // 空重放：一条 prompt 都不发。
      expect(calls.map((call) => call.endpoint)).toEqual([
        "session/fork",
        "workspace/archiveSession",
      ]);
      // 草稿进的是**子会话**那一格：切过去就在，父会话不受影响。
      expect(drafts).toEqual([{ sessionId: child, text: DRAFT }]);
      expect(drafts.filter((entry) => entry.sessionId === "s1")).toEqual([]);
      expect(persisted("s1")).toBeNull();
      expect(opened).toEqual([child]);
    } finally {
      await dispose();
    }
  });

  test("recall：子会话还没在客户端起来（scope 解析不到）就把草稿交给它的持久草稿位", async () => {
    const child = "orphan-child";
    const { sessions, drafts } = fakeSessions({ unresolvable: [child] });
    const { remote } = fakeRemote({ childForked: child });
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").recall(["第一块", "第二块"], 6)).toBe(true);
      // 输入面拿不到不能装作写过：草稿落在**子会话**的持久草稿位，导航起来后上游自己读回。
      expect(drafts).toEqual([]);
      // 交接的载荷就是官方 store 写出来的那一份：`draft` 是 `DraftInput`（纯文本足够），
      // `view` / `viewRequest` 是 `init()` 那份（重新水合是**整体替换**，缺键会变成 `undefined`）。
      expect(persisted(child)).toEqual({ draft: DRAFT, view: null, viewRequest: null });
      // 父会话那一格（内存与持久）都还是空的。
      expect(persisted("s1")).toBeNull();
      expect(opened).toEqual([child]);
    } finally {
      await dispose();
    }
  });

  test("recall：作用域在、输入面没挂上也一样交到持久草稿位（「拿不到就跳过」正是丢掉草稿的那个守卫）", async () => {
    const child = "faceless-child";
    const { sessions, drafts } = fakeSessions({ faceless: [child] });
    const { remote } = fakeRemote({ childForked: child });
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").recall(["第一块", "第二块"], 6)).toBe(true);
      expect(drafts).toEqual([]);
      expect(persisted(child)?.draft).toBe(DRAFT);
      expect(persisted("s1")).toBeNull();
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

  test("fork 单跳：直接调上游 session/fork，成功后切到子会话", async () => {
    const child = "fork-child";
    const { sessions, drafts } = fakeSessions();
    const { remote, calls } = fakeRemote({ childForked: child });
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").fork(8)).toBe(true);
      expect(calls).toEqual([{ endpoint: "session/fork", args: { sessionId: "s1", atSeq: 8 } }]);
      expect(opened).toEqual([child]);
      // 分叉也不回填草稿。
      expect(drafts).toEqual([]);
      expect(persisted(child)).toBeNull();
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

  test("recall 之后当前会话是子会话（用户的战场在新会话里）", async () => {
    const { sessions } = fakeSessions();
    const { remote } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").recall(["hello"], 6)).toBe(true);
      expect(opened).toEqual(["child-forked"]);
    } finally {
      await dispose();
    }
  });
});
