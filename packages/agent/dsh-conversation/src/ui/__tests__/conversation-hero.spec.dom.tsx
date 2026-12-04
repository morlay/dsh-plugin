/**
 * 空白会话的主区形态：`ui-conversation` 的 hero（居中输入）vs 底部常驻输入栏。
 *
 * 判据在上游 `ConversationMainPanel` 里：`hero = sessionId === undefined
 * || (conversationPhase(session, conversation) === 'blank' && (openState === 'open'
 * || summaryBlank === true))`，其中 `session` 来自我们 `SessionController.binding()` 的
 * `SessionSnapshot`。
 *
 * 装配方式与生产同形：**真 renderer** 从根渲染，座位（面板 / content 工厂 / composer bar）都是真组件，
 * 标准 props 由渲染器按作用域合成；本 spec 只注册槽位、并在两条子位置上放**观察者**读它收到的 props。
 */
import { ConversationContent } from "@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/ConversationContent.tsx";
import { ConversationRoot } from "@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/ConversationRoot.tsx";
import type { ConversationContentProps } from "@deepseek-ai/dsh-client-ui-conversation/src/client/contract/slots.ts";
import { bootstrapApplication, configure } from "@morlay/zephyr";
import {
  ClientConnectionDefault,
  ConfigFormsInMemory,
  Locale,
  Slots,
  UiRenderer,
  provideClientConnection,
  provideClientRemote,
  provideLocale,
  provideRenderer,
} from "@morlay/zephyr-app/client";
import type {
  PropsRenderSlots,
  ScopedStandardSourceBinding,
  SlotScopeAdapter,
} from "@deepseek-ai/dsh-client-ui-slots/client";
import { describe, expect, test } from "@morlay/dsh-conversation/testing";
import { onTestFinished, vi } from "vitest";
import type { ReactNode } from "react";
import { SessionController } from "@morlay/dsh-conversation/contract";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { provideSessionsStore } from "../sessions.provide.ts";
import { MockHost, MockHostTransport, controlStreams } from "@morlay/zephyr-app/testing";
import { EMPTY_CONVERSATION_SNAPSHOT } from "@deepseek-ai/dsh-client-ui-conversation/src/client/contract/snapshot.ts";
import { stringFieldOf } from "../../__tests__/support/wire.ts";

/** 上游面板真正读到的两个席位：`conversation.composer.bar` 的 props 与 content 工厂的入参。 */
interface Captured {
  readonly composerBar: { variant?: string | undefined }[];
  readonly content: { hero?: boolean | undefined; phase?: string | undefined }[];
}

/** 一行宿主的会话摘要（`session/list` 的 byId 形状）。 */
function summaryOf(id: string, blank: boolean): Record<string, unknown> {
  return {
    id,
    sessionId: id,
    title: `会话 ${id}`,
    cwd: "/tmp/w",
    blank,
    running: false,
    agentAvailable: true,
    updatedAt: 1,
    retainedBy: {},
  };
}

/**
 * `session-maybe` 作用域的最小 adapter：绑定里带**真的** `useSession` / `useSessions` / `useProjection`
 * （读 `SessionController` 的 binding 与目录），`renderArea` 原样放行。
 * 真装配里这一份由上游 `ui-session` 行装，读的是同一批数据。
 * @param ctx - 作用域的 cordis ctx（渲染器按它算代际 key）。
 * @param sessions - 会话契约（数据面）。
 * @returns 一份 adapter。
 */
function sessionMaybeAdapterOf(ctx: ScopedStandardSourceBinding["ctx"], sessions: SessionController): SlotScopeAdapter {
  const bindingOf = (): ScopedStandardSourceBinding => {
    const list = sessions.list.getSnapshot();
    const sessionId = list.ids[0];
    const session = sessionId === undefined ? undefined : sessions.binding(sessionId)?.session;
    return {
      key: String(sessionId ?? ""),
      ctx,
      hooks: {},
      keyedHooks: {},
      props: {
        sessionId,
        // 三个 selector hook：数据源是现成快照，selector 立即求值。
        useSession: <Selected,>(selector: (snapshot: unknown) => Selected): Selected =>
          selector(session?.getSnapshot()),
        useSessions: <Selected,>(selector: (snapshot: unknown) => Selected): Selected =>
          selector(list),
        useProjection: (key: string, selector?: (value: unknown) => unknown): unknown => {
          const face = session?.projections.faceOf(key);
          const value = face?.getSnapshot();
          return selector === undefined ? value : selector(value);
        },
      },
    };
  };
  // 绑定**只算一次**：`useSyncExternalStore` 按 `getSnapshot()` 的返回身份比较，每次新建对象会无限重渲染。
  const binding = bindingOf();
  const source = { getSnapshot: () => binding, subscribe: () => () => {} };
  return { current: source, bindingSource: () => source, renderArea: (_binding, props) => props.children };
}

/**
 * content 工厂的占据者：**真** `ConversationContent`，外加把面板算出的结论记一笔。
 *
 * 判据是「面板给 content 的那一次调用的结论」（`hero` / `phase`），所以在这里读自己的入参；
 * 渲染照旧交给上游组件（`conversation.composer.bar` 的形态由它决定）。
 * @param props - 工厂的完整 props（标准席位、注入面与入参都由渲染器合成）。
 * @returns content 节点。
 */
function ContentHost(props: ConversationContentProps): ReactNode {
  capturedContent.push({ hero: props.hero, phase: props.phase });
  return <ConversationContent {...props} />;
}

/** 观察者：`conversation.composer.bar`。记下 owner props 里的 `variant`。 */
const capturedContent: Captured["content"] = [];
const capturedBar: Captured["composerBar"] = [];

/**
 * 观察者：composer bar 座位。
 * @param props - 座位拿到的 owner props。
 * @returns 不渲染。
 */
function BarProbe(props: unknown): ReactNode {
  capturedBar.push({ variant: stringFieldOf(props, "variant") });
  return null;
}

/**
 * 根位置的占据者：把会话主面板渲染出来（owner props 照 `ConversationShellInjected` 的注入面给）。
 * @param props - 根位置的 props（子位置的 `renderSlot` 由渲染器给）。
 * @returns 主面板节点。
 */
function RootShell(props: PropsRenderSlots<"main.conversation">): ReactNode {
  return props.renderSlot("main.conversation", {});
}

/**
 * 起真 store + mock 宿主，并把目录预置成一行。
 * @param blank - 该行在 wire 上的 `blank`（空白会话为 true）。
 * @returns 应用、契约实例与渲染挂载点。
 */
async function boot(blank: boolean): Promise<{ app: Awaited<ReturnType<typeof bootstrapApplication>>; sessions: SessionController; container: HTMLElement }> {
  const host = new MockHost(
    {
      "session/list": () => ({ items: [{ sessionId: "s1", ...summaryOf("s1", blank) }] }),
      "session/prompt": () => ({ ok: true }),
    },
    { ...controlStreams, "session/follow": async function* () {} },
  );
  const app = await bootstrapApplication({
    providers: [
      ...provideClientConnection(
        configure(ClientConnectionDefault, { origin: "http://127.0.0.1:1" }),
      ),
      ...provideClientRemote(),
      { provide: MockHost, useValue: host },
      MockHostTransport,
      ...provideSessionsStore(),
      // 渲染面：座位由真 renderer 从根渲染，标准 props 由它按作用域合成。
      ...provideRenderer(),
      ConfigFormsInMemory,
      ...provideLocale(),
    ],
    timeoutMs: 8_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  const sessions = app.get(SessionController);
  // 装配时的那次目录拉取是 fire-and-forget：先等它落地，否则下面的 `ids[0]` 是空的（也就 retain 不到）。
  await sessions.refresh();
  // 上游 `ClientSessions.binding(id)` 读的是**已物化 scope**：先 retain 一次。
  const sessionId = sessions.list.getSnapshot().ids[0];
  if (sessionId !== undefined) sessions.retain(sessionId, { source: "gateway" });
  document.body.innerHTML = '<div id="root"></div>';
  const container = document.getElementById("root");
  if (container === null) throw new Error("夹具缺 #root");
  return { app, sessions, container };
}

/**
 * 一份恒定的可观察源（标准席位的空投影用）。
 * @param value - 快照值。
 * @returns `HostObservable`。
 */
function observableOf<T>(value: T): { getSnapshot(): T; subscribe(listener: () => void): () => void } {
  return { getSnapshot: () => value, subscribe: () => () => {} };
}

/**
 * 把会话主面板装配出来并从根渲染。
 * @param app - 装配结果。
 * @param sessions - 会话契约（作用域绑定的数据面）。
 * @param container - 渲染挂载点。
 * @returns 卸载函数。
 */
function mountPanel(
  app: Awaited<ReturnType<typeof bootstrapApplication>>,
  sessions: SessionController,
  container: HTMLElement,
): () => void {
  capturedContent.length = 0;
  capturedBar.length = 0;
  const slots = app.get(Slots);
  const locale = app.get(Locale);
  // 面板与工厂都声明 `locale: 'conversation'`：注册一份空字典并由本 spec 切到中文。
  locale.register("conversation", { zh: {} });
  locale.setLocale("zh");
  // 根标准源：面板读的全局席位（`useConversation` / `useWorkspaces` / `useSessionStatus` …）都从这里来。
  // 真装配里由各 UI 行经 `slots.provideRoot({ hooks })` 发布；本 spec 给它们的**空投影**。
  slots.provideRoot({
    hooks: {
      conversation: observableOf(EMPTY_CONVERSATION_SNAPSHOT),
      workspaces: observableOf({ phase: "ready", items: [] }),
      sessionStatus: observableOf(new Map()),
      input: observableOf({ text: "", attachmentIds: [] }),
    },
  });
  const scopeCtx = sessions.binding(SessionId("s1"))?.ctx;
  if (scopeCtx === undefined) throw new Error("binding 没有 ctx：会话作用域没物化");
  // `session-maybe` 与 `session` 解析同一个 adapter（上游 `installScope` 只收 `session`）。
  slots.installScope("session", sessionMaybeAdapterOf(scopeCtx, sessions));
  // content 工厂：面板按它算出的 `hero` / `phase` 调它（观察者记下入参）。
  slots.registerFactory(
    {
      name: "conversation.content",
      scope: "session-maybe",
      locale: "conversation",
      // 声明表照上游 `apply.ts` 的那一份（`SlotMap` 把九个子位置都钉住了）。
      children: {
        "conversation.session": { kind: "single", scope: "session" },
        "conversation.composer": { kind: "chain", scope: "session" },
        "conversation.composer.bar": { kind: "single", scope: "session-maybe" },
        "conversation.input.dock": { kind: "list", scope: "session" },
        "conversation.hero.frame": { kind: "hoc", scope: "root" },
        "conversation.hero.brand.mark": { kind: "single", scope: "root" },
        "conversation.hero.workspace": { kind: "single", scope: "root" },
        "conversation.hero.agentPreset": { kind: "single", scope: "session-maybe" },
        "conversation.hero.options": { kind: "list", scope: "session" },
      },
      slots: { views: { scope: "session" }, widthControls: { scope: "root" } },
      // 注入面：本 spec 不读草稿块、不切会话，给最小面。
      inject: () => ({
        hooks: { composerBlock: { getSnapshot: () => undefined, subscribe: () => () => {} } },
        moveDraft: () => {},
      }),
    },
    ContentHost,
  );
  slots.register({ name: "conversation.composer.bar" }, BarProbe);
  slots.register(
    {
      name: "root",
      children: {
        "main.conversation": {
          kind: "single",
          scope: "session-maybe",
          inject: { openWorkspace: async () => {} },
        },
      },
    },
    RootShell,
  );
  // 被测的就这一行：上游会话主面板（它的 hero/active 分支决定两个席位的形态）。
  slots.register(
    {
      name: "main.conversation",
      children: { "conversation.header": { kind: "single", scope: "session-maybe" } },
      inject: () => ({ openWorkspace: async () => {} }),
    },
    ConversationRoot,
  );
  return app.get(UiRenderer).mount(container);
}

/**
 * 等观察者收到面板的那一次调用（根渲染是异步的）。
 * @returns 上屏后解析。
 */
async function panelMounted(): Promise<void> {
  await vi.waitFor(() => {
    expect(capturedContent.length, "面板没有调 content 工厂").toBeGreaterThan(0);
    expect(capturedBar.length, "面板没有渲染 composer bar").toBeGreaterThan(0);
  });
}

describe("空白会话的主区形态（hero vs 底部输入栏）", { timeout: 10_000 }, () => {
  test("wire 行 blank=true 的会话渲染成 hero：居中输入（variant='hero'）", async () => {
    const { app, sessions, container } = await boot(true);
    const unmount = mountPanel(app, sessions, container);
    onTestFinished(() => unmount());
    await panelMounted();
    expect(capturedContent[0]?.hero, "空白会话应走 hero 形态").toBe(true);
    expect(capturedContent[0]?.phase).toBe("hero");
    expect(capturedBar[0]?.variant, "空白会话的输入框是居中 hero").toBe("hero");
  });

  test("有消息的会话（行 blank=false）仍是底部常驻输入栏（variant='composer'）", async () => {
    const { app, sessions, container } = await boot(false);
    const unmount = mountPanel(app, sessions, container);
    onTestFinished(() => unmount());
    await panelMounted();
    expect(capturedContent[0]?.hero).toBe(false);
    expect(capturedContent[0]?.phase).toBe("active");
    expect(capturedBar[0]?.variant).toBe("composer");
  });

  test("空白会话发出第一条 prompt 被收下后，立刻切到常驻输入栏（不再居中）", async () => {
    const { app, sessions, container } = await boot(true);
    const binding = sessions.binding(SessionId("s1"));
    expect(binding).toBeDefined();
    // 行在 wire 上仍是 blank=true（宿主还没回推新行）：本端首发就必须把它翻成「非空白」，
    // 否则 hero 会把刚发过消息的会话继续居中。
    await binding?.session.prompt([], "queue");
    const unmount = mountPanel(app, sessions, container);
    onTestFinished(() => unmount());
    await panelMounted();
    expect(capturedContent[0]?.hero).toBe(false);
    expect(capturedBar[0]?.variant).toBe("composer");
  });
});
