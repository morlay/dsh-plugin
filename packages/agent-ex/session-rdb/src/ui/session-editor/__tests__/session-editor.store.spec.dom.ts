// 浏览器半的门控闭环：三个动作的入口与**顺序** —— 派生走客户端面 `sessions.fork`（子会话当场入目录），
// 重放走原始 remote `session/prompt`，归档走 `uiWorkspace.archiveSession`；撤回把草稿回填 composer 的
// 子会话那一格；失败返回 false 且不阻塞下一次；上一次未落定时不重复提交。
//
// **顺序是判据**（用户报的「切过去跳一下」就在这条顺序上）：
//
//   fork -> [回填草稿] -> openSession(子会话) -> archiveSession(源会话)
//
// 归档若落在切之前，`uiWorkspace.archiveSession` 会对「当前主视图」调 `clearMain()`：主视图先被清空
// （父会话消失 → 空态），过一帧才设成子会话 —— 那就是跳。
import { bootstrapApplication } from "@morlay/zephyr";
import { SessionController, UiWorkspace } from "@morlay/dsh-conversation/contract";
import { Locale, Remote } from "@morlay/zephyr-app/client";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { vi } from "vitest";
import { SessionEditorStore } from "../session-editor.store.ts";
import type { MessageContentBlock } from "../session-editor.derive.ts";
import { recordView } from "../../shape.ts";

interface Invocation {
  endpoint: string;
  args: Readonly<Record<string, unknown>>;
}

interface FakeRemote {
  readonly remote: unknown;
  readonly calls: Invocation[];
}

interface FakeRemoteOptions {
  readonly childCreated?: string;
  /** 按子会话 id 给的待发输入 id（`inbox.next-turn`）。 */
  readonly pending?: Readonly<Record<string, readonly string[]>>;
}

// 假 remote：派生链上走原始 wire 的那几跳（`session/create` · `prompt` · `projections` · `updateQueue`），
// 逐条记录调用。
//
// `fork` 与 `archiveSession` **不在这里**：它们归客户端面（`sessions.fork` / `uiWorkspace.archiveSession`），
// 由下面那两份替身记录 —— 这正是本轮判据要盯的入口。
//
// `pending` 是子会话的待发输入（`inbox` 投影）：`projections` 读它、`updateQueue` 逐条删 —— 判据要的是
// 「派生之后先清、再重放」这个顺序，以及「读到几条就删几条」。
function fakeRemote(options: FakeRemoteOptions = {}): FakeRemote {
  const createChild = options.childCreated ?? "child-created";
  const pending = new Map(Object.entries(options.pending ?? {}));
  const calls: Invocation[] = [];
  const record = (endpoint: string, args: Readonly<Record<string, unknown>>): void => {
    calls.push({ endpoint, args });
    trace.push(endpoint);
  };
  const ok = (value: unknown): unknown => ({ ok: true, value });
  const remote = {
    session: {
      create: async (request: Readonly<Record<string, unknown>>) => {
        record("session/create", request);
        return ok({ sessionId: createChild });
      },
      prompt: async (request: Readonly<Record<string, unknown>>) => {
        record("session/prompt", request);
        return ok({ accepted: true });
      },
      // 子会话的待发输入（`inbox` 投影）：条目在 wire 上就是带 `id` 的 JSON。
      projections: async (request: Readonly<Record<string, unknown>>) => {
        record("session/projections", request);
        const ids = pending.get(String(request["sessionId"])) ?? [];
        return ok({
          kind: "sequenced",
          asOfSeq: 0,
          values: { inbox: { "next-turn": ids.map((id) => ({ id })), "next-step": [] } },
        });
      },
      updateQueue: async (request: Readonly<Record<string, unknown>>) => {
        const sessionId = String(request["sessionId"]);
        const itemId = String(request["itemId"]);
        record(`session/updateQueue:${itemId}`, request);
        pending.set(
          sessionId,
          (pending.get(sessionId) ?? []).filter((id) => id !== itemId),
        );
        return ok({ accepted: true });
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
//
// `fork` 是**客户端面**那一跳（真实现里它在同一拍把子会话植入客户端目录）：替身只回 id 并留痕，
// 因为「当场入目录」是上游 `sessions/manager.ts` 的职责，由上游用例覆盖。
function fakeSessions(
  options: {
    unresolvable?: readonly string[];
    faceless?: readonly string[];
    childForked?: string;
    forkFails?: boolean;
  } = {},
): {
  sessions: {
    fork(opts: { sessionId: string; atSeq?: number }): Promise<string>;
    scope(id: string): unknown;
  };
  drafts: Array<{ sessionId: string; text: string }>;
} {
  const drafts: Array<{ sessionId: string; text: string }> = [];
  const forkChild = options.childForked ?? "child-forked";
  const unresolvable = new Set(options.unresolvable ?? []);
  const faceless = new Set(options.faceless ?? []);
  const sessions = {
    fork: async (opts: { sessionId: string; atSeq?: number }): Promise<string> => {
      trace.push(`fork:${opts.sessionId}@${String(opts.atSeq)}`);
      if (options.forkFails === true) throw new Error("分叉失败");
      return forkChild;
    },
    scope: (id: string) => {
      if (unresolvable.has(id)) return undefined;
      if (faceless.has(id)) return { get: () => undefined };
      return {
        get: (name: string) =>
          name === "conversation"
            ? {
                input: {
                  for: () => ({ setDraft: (text: string) => drafts.push({ sessionId: id, text }) }),
                },
              }
            : undefined,
      };
    },
  };
  return { sessions, drafts };
}

// 目标会话的**持久草稿位**：上游 `dsh.conversation.<sessionId>`（`readConversationDraft` 的读法）。
const PERSIST = "dsh.conversation.";
// `draft` 是上游的 `DraftInput`（纯文本或语义快照）——判据只认写进去的那份是什么。
interface PersistedDraft {
  readonly draft?: unknown;
  readonly view?: unknown;
  readonly viewRequest?: unknown;
}

// 存进去的是 JSON：解析结果按**记录**判一次（`JSON.parse` 的类型是 `any`，断言只会把形状问题藏起来）。
const persisted = (sessionId: string): PersistedDraft | null => {
  const raw = localStorage.getItem(PERSIST + sessionId);
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  const record = recordView(parsed);
  if (record === undefined) throw new TypeError(`持久草稿不是对象：${raw}`);
  return record;
};

const localeStub = {
  register: () => () => {},
  bind: () => () => "",
  getSnapshot: () => ({}),
  subscribe: () => () => {},
};

// 派生之后切到哪个会话（`uiWorkspace.openSession` 的入参）。
const opened: string[] = [];

// 跨面的调用序列：派生 → 回填 → 切 → 归档，顺序本身是判据（见文件头）。
const trace: string[] = [];

async function storeWith(
  remote: unknown,
  sessions: unknown,
  options: { archiveFails?: boolean } = {},
): Promise<{ store: SessionEditorStore; dispose: () => Promise<void> }> {
  const archiveFails = options.archiveFails === true;
  opened.length = 0;
  trace.length = 0;
  const app = await bootstrapApplication({
    providers: [
      { provide: Remote, useValue: remote },
      { provide: SessionController, useValue: sessions },
      {
        provide: UiWorkspace,
        useValue: {
          openSession: (target: unknown) => {
            opened.push(String(target));
            trace.push(`open:${String(target)}`);
          },
          archiveSession: async (target: unknown) => {
            trace.push(`archive:${String(target)}`);
            if (archiveFails) throw new Error("归档失败");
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

// 一条用户消息的内容（重试要重放的就是它）：形状就是 face 的入参（`node.data.content`）。
const content: readonly MessageContentBlock[] = [{ type: "text", text: "hello" }];

// 铸出来的 prompt 去重键：形状是 UUID，且每次都不一样。
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

// 撤回的草稿是多块按空行拼回的：换行符用常量写明，别在断言里藏转义。
const NL = String.fromCharCode(10);
const DRAFT = ["第一块", "第二块"].join(NL + NL);

describe("SessionEditorStore 的动作闭环", () => {
  test("retry：从该轮之前 fork、重放这条输入、**切到子会话之后**才归档源会话", async () => {
    const child = "retry-child";
    const { sessions, drafts } = fakeSessions({ childForked: child });
    const { remote, calls } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    try {
      // turnStartSeq = 6 -> atSeq = 5（含切点，落在上一轮的 turn/end 上）。
      expect(await store.faceOf("s1").retry(6, content)).toBe(true);
      // **顺序判据**：派生 -> 重放 -> 切到子会话 -> 归档源会话。
      // 归档落在切之前的话，`archiveSession` 的 `clearMain()` 会先把主视图清空（用户看到的是跳）。
      expect(trace).toEqual([
        "fork:s1@5",
        "session/projections",
        "session/prompt",
        `open:${child}`,
        "archive:s1",
      ]);
      // 重放那一跳仍是原始 remote（只有它带 requestId 去重键）；它前面那一跳是读子会话的待发输入。
      const prompts = calls.filter((call) => call.endpoint === "session/prompt");
      expect(prompts).toHaveLength(1);
      expect(prompts[0]?.args).toMatchObject({ sessionId: child, mode: "queue" });
      expect(prompts[0]?.args["content"]).toEqual([{ type: "text", text: "hello" }]);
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
      // 空前缀那条分支不派生（`session/create`），所以 trace 里没有 fork。
      expect(trace).toEqual([
        "session/create",
        "session/prompt",
        "open:child-created",
        "archive:s1",
      ]);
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

  test("recall：派生 + 回填草稿 + 切到子会话，**最后**才归档（不重放）", async () => {
    const child = "recall-child";
    const { sessions, drafts } = fakeSessions({ childForked: child });
    const { remote, calls } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").recall(["第一块", "第二块"], 6)).toBe(true);
      // 顺序判据：派生 -> 清继承的待发输入 -> 切 -> 归档（回填发生在切之前，见下一条断言）。
      expect(trace).toEqual(["fork:s1@5", "session/projections", `open:${child}`, "archive:s1"]);
      // 空重放：一条 prompt 都不发（原始 remote 只剩「读子会话待发输入」那一跳）。
      expect(calls.filter((call) => call.endpoint === "session/prompt")).toEqual([]);
      // 草稿进的是**子会话**那一格：切过去就在，父会话不受影响。
      expect(drafts).toEqual([{ sessionId: child, text: DRAFT }]);
      expect(drafts.filter((entry) => entry.sessionId === "s1")).toEqual([]);
      expect(persisted("s1")).toBeNull();
      expect(opened).toEqual([child]);
    } finally {
      await dispose();
    }
  });

  test("派生之后把子会话继承的待发输入逐条删掉（读几条删几条，走用户删排队消息那条 wire）", async () => {
    const child = "pending-child";
    const { sessions } = fakeSessions({ childForked: child });
    const { remote, calls } = fakeRemote({ pending: { [child]: ["p1", "p2"] } });
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").recall(["第一块"], 6)).toBe(true);
      expect(
        calls
          .filter((call) => call.endpoint.startsWith("session/updateQueue"))
          .map((call) => call.endpoint),
      ).toEqual(["session/updateQueue:p1", "session/updateQueue:p2"]);
      // 删的是**子会话**的队列（父会话那一格不动）。
      for (const call of calls.filter((item) => item.endpoint.startsWith("session/updateQueue"))) {
        expect(call.args).toMatchObject({ sessionId: child, action: { kind: "remove" } });
      }
    } finally {
      await dispose();
    }
  });

  test("recall：子会话还没在客户端起来（scope 解析不到）就把草稿交给它的持久草稿位", async () => {
    const child = "orphan-child";
    const { sessions, drafts } = fakeSessions({ childForked: child, unresolvable: [child] });
    const { remote } = fakeRemote();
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
    const { sessions, drafts } = fakeSessions({ childForked: child, faceless: [child] });
    const { remote } = fakeRemote();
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

  test("归档失败仍是生效（部分成功，不回滚子会话、也不回滚已经切过去的视图）", async () => {
    const { sessions } = fakeSessions();
    const { remote } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions, { archiveFails: true });
    try {
      expect(await store.faceOf("s1").retry(6, content)).toBe(true);
      // 归档在最后：它失败不影响前面那两步（派生 + 切会话已经完成）。
      expect(opened).toEqual(["child-forked"]);
      expect(trace.at(-1)).toBe("archive:s1");
    } finally {
      await dispose();
    }
  });

  test("派生失败返回 false 且不阻塞下一次操作", async () => {
    let failing = true;
    const { sessions: base } = fakeSessions();
    const { remote } = fakeRemote();
    const forked: string[] = [];
    const sessions = {
      ...base,
      fork: async (opts: { sessionId: string; atSeq?: number }): Promise<string> => {
        forked.push(`${opts.sessionId}@${String(opts.atSeq)}`);
        if (failing) throw new Error("分叉失败");
        return "child";
      },
    };
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      const face = store.faceOf("s1");
      expect(await face.retry(6, content)).toBe(false);
      failing = false;
      expect(await face.retry(6, content)).toBe(true);
      expect(forked).toHaveLength(2);
    } finally {
      await dispose();
    }
  });

  test("上一次操作未落定时不重复提交", async () => {
    const gate = Promise.withResolvers<void>();
    const { sessions: base } = fakeSessions();
    const { remote } = fakeRemote();
    const forked: string[] = [];
    const sessions = {
      ...base,
      fork: async (): Promise<string> => {
        forked.push("fork");
        await gate.promise;
        return "child";
      },
    };
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      const face = store.faceOf("s1");
      const first = face.retry(6, content);
      expect(await face.recall(["hello"], 6)).toBe(false);
      gate.resolve();
      expect(await first).toBe(true);
      expect(forked).toHaveLength(1);
    } finally {
      await dispose();
    }
  });

  test("fork 单跳：走客户端面 sessions.fork，成功后切到子会话（归档不掺进来）", async () => {
    const child = "fork-child";
    const { sessions, drafts } = fakeSessions({ childForked: child });
    const { remote, calls } = fakeRemote();
    const { store, dispose } = await storeWith(remote, sessions);
    try {
      expect(await store.faceOf("s1").fork(8)).toBe(true);
      expect(trace).toEqual([`fork:s1@8`, `open:${child}`]);
      expect(calls).toEqual([]);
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
