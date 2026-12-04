// 装配面守护：浏览器半的装配函数装出两件事——两条 chat-node 渲染注册到 `conversation.chat.node`，
// 管理页的 main 面板与 nav 行按同一个 id 成对注册。
//
// 只装本面 + 最小的槽位宿主（`provideRenderer`），不引上游 client 行：那批产物是浏览器模块工厂，
// node 侧加载不了。
import type { ReactNode } from "react";
import { bootstrapApplication } from "@morlay/zephyr";
import { provideRenderer, Slots } from "@morlay/zephyr-app/client";
import { SessionController } from "@morlay/dsh-conversation/contract";
import { UiWorkspace } from "@morlay/dsh-conversation/contract";
import { Locale, Remote, RemoteTransport } from "@morlay/zephyr-app/client";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { provideBetterSessionUi } from "../better-session.provide.ts";

const remoteStub = {
  invoke: async () => ({ ok: true, value: { sessionId: "s1", queuedTurns: 0 } }),
};

const sessionsStub = {
  refresh: async () => undefined,
  binding: () => undefined,
  scope: () => undefined,
};

const workspaceStub = {
  archiveSession: async () => undefined,
  unarchiveSession: async () => undefined,
};

// 字典面：本包在视图 `onInit` 里注册两份字典。
//
// 替身照上游语义（`client/locale/src/client/index.ts:404-441`）：同一 ns + locale 二次注册抛，
// 返回的 disposer 摘掉本次注册的那几个 locale——这样「注册了没撤」在卸载之后还看得见。
const registered: string[] = [];
const dicts = new Map<string, Set<string>>();
const localeStub = {
  register: (ns: string, entries: Readonly<Record<string, unknown>>) => {
    const locales = dicts.get(ns) ?? new Set<string>();
    dicts.set(ns, locales);
    for (const locale of Object.keys(entries)) {
      if (locales.has(locale)) {
        throw new Error(`locale namespace "${ns}" already has locale "${locale}"`);
      }
    }
    for (const locale of Object.keys(entries)) locales.add(locale);
    registered.push(ns);
    return () => {
      const owner = dicts.get(ns);
      if (owner === undefined) return;
      for (const locale of Object.keys(entries)) owner.delete(locale);
    };
  },
  bind: () => (key: string) => key,
  getSnapshot: () => ({ revision: 0 }),
  subscribe: () => () => {},
};

// 三个子槽的声明表与 root 宿主的注入面：形状照生产（`ui-chat` / `ui-layout` 给的就是这几格）。
// chat-node 那一格带 `inject`（上游 `ChatNodeInjected`：三个 hook 工厂）——声明里不写它，宿主就编不过。
const ROOT_CHILDREN = {
  "conversation.chat.node": {
    kind: "keyed",
    scope: "session",
    inject: {
      hooks: {
        turnData: () => unreadFixture("turnData"),
        disclosure: () => unreadFixture("disclosure"),
        groupAction: () => unreadFixture("groupAction"),
      },
    },
  },
  main: { kind: "keyed", scope: "root" },
  "sidebar.panellist": { kind: "list", scope: "root" },
} as const;

// root 宿主的注入面：本用例不断言它，给了也不会被调用。
const rootInjected = (): Record<string, never> => unreadFixture("root 的注入面");

/**
 * 用例里不该被调用的一处（声明面只要求「在场」，不要求被调用）。
 * @param what - 哪一处。
 * @returns 从不返回。
 * @throws 总是抛：它被调用就是用例写错了。
 */
function unreadFixture(what: string): never {
  throw new Error(`[spec] ${what} 不该被调用`);
}

/** root 宿主：把声明的子槽渲染出来（声明即授权，不渲染就等于没声明）。 */
function RootHost(props: { renderSlot(key: string, owner?: unknown): ReactNode }): ReactNode {
  return props.renderSlot("main");
}

/** 在场字典：namespace → 已注册的 locale（上游的 ns map 建了就不删，所以摘空之后仍以空集合在场）。 */
function liveDictionaries(): Record<string, string[]> {
  return Object.fromEntries([...dicts].map(([ns, locales]) => [ns, [...locales].sort()]));
}

describe("浏览器半的装配面", () => {
  test("装出两条 chat-node 注册与一对 main / sidebar.panellist 注册", async () => {
    const app = await bootstrapApplication({
      providers: [
        ...provideRenderer(),
        { provide: Remote, useValue: remoteStub },
        // 转发走 `transport`（我们的组不注册进上游 `remote`）；这里的调用面与上面同形。
        { provide: RemoteTransport, useValue: remoteStub },
        { provide: SessionController, useValue: sessionsStub },
        { provide: UiWorkspace, useValue: workspaceStub },
        { provide: Locale, useValue: localeStub },
        ...provideBetterSessionUi(),
      ],
      timeoutMs: 8_000,
    });
    const slots = app.get(Slots);
    try {
      // 位置由上游声明：这里按生产的 children 表形状先声明出来（`ui-chat` / `ui-layout` 在生产里给）。
      // 表是按 `SlotMap` 逐格校验的（`kind` / `scope` / 该位置共用的 `inject` 面都在内），
      // 所以这份替身要真的把那三格写对——`as never` 只是把「哪里不对」这件事藏到运行期。
      slots.register({ name: "root", inject: rootInjected, children: ROOT_CHILDREN }, RootHost);
      await Promise.resolve();

      // 覆盖官方那两条：priority -1（lowest renders，我们这份生效）、locale 与行一致、inject 面在场。
      const nodes = slots.entries("conversation.chat.node");
      expect(nodes.map((entry) => entry.options.key)).toEqual(["user", "steering"]);
      for (const entry of nodes) {
        expect(entry.options.priority).toBe(-1);
        expect(entry.locale).toBe("chat");
        expect(typeof entry.inject).toBe("function");
      }

      // nav 行与主面板同一个 id：layout 点 nav 行时要能在 main 里找到这个 key。
      expect(slots.entries("main").map((entry) => entry.options.key)).toEqual(["conversations"]);
      const rows = slots.entriesOfSlot("sidebar.panellist");
      expect(rows.map((entry) => entry.options.id)).toEqual(["conversations"]);
      expect(rows[0]?.options.order).toBe(1);
      // nav 行标签来自本包字典（`panel` 键），与页面标题同一个绑定。
      expect(rows[0]?.options.label).toBeTypeOf("function");
      // 每个字典 namespace 只注册一次：上游对同一 namespace + locale 二次注册会抛。
      // 这里是**第二个 i18n namespace**（页面文案 / 消息动作行文案各一份），不是新增 slot 注册：
      // 上面 chat-node 的两条 keyed 注册数与 main / sidebar.panellist 的成对注册都没变。
      expect(registered).toEqual(["conversationManager", "sessionEditor"]);
      expect(liveDictionaries()).toEqual({
        conversationManager: ["en", "zh"],
        sessionEditor: ["en", "zh"],
      });
    } finally {
      await app.dispose();
    }
    // ② 卸载归零：行没了，它注册进上游 `locale` 的字典也必须走——留一份就会在重装本面时撞单占规则
    // （`locale namespace "conversationManager" already has locale "zh"`）。
    expect(liveDictionaries()).toEqual({ conversationManager: [], sessionEditor: [] });
  });
});
