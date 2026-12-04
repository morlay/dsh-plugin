// 判据：`SlotScopes` 台账覆盖**所有**经 `Slots.installScope` 装的 adapter——包括上游行自己装的那一笔。
//
// 咬的是右栏空白那条链：上游 `ui-session` 行直连 `ctx.slots.installScope('session', adapter)` →
// 台账缺一笔 → `scopeOf('session')` 空 → `SidebarRight.mounted` 恒空 → `views.source` 空 →
// 上游 `RightbarRoot` 渲染零个 `[data-sidebar-right-session]`。
//
// 座位那一段照真装配同形写（`rightbar` 槽 + 上游 `RightbarRoot` + 上游 `SidebarSessionViews`），
// 唯一的替身是 `ISessions`：框架层不认识会话域（红线①），`retain()` 的产物只用它的 `ready` 与 `release()`。
import type {
  SlotScopeAdapter,
  StandardSourceBinding,
} from "@deepseek-ai/dsh-client-ui-slots/client";
import { registerAtRuntime } from "../slot-registration.ts";
import { isObjectLike } from "../../shape.ts";
import { slotsOfCtx } from "./support/ctx-slots.ts";
import { SidebarSessionViews } from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/session-views.ts";
import { RightbarRoot } from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/shell/RightbarRoot.tsx";
import {
  bootstrapApplication,
  configure,
  inject,
  Injectable,
  type Context,
  type OnInit,
  type ProviderEntry,
} from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished, vi } from "vitest";
import {
  ConfigFormsInMemory,
  installMemoryStorage,
  provideClientChain,
  provideLayout,
  provideSidebarRight,
  provideTheme,
  RootStandardFallback,
  SidebarRight,
  SidebarRightDefault,
  SidebarRightTabs,
  SlotScopes,
  Slots,
  UiRenderer,
} from "@morlay/zephyr-app/client";

/** 座位视图构造参数（上游 `ISessions`）：框架层不认识会话域，这里只用到它的 `retain`。 */
type SessionsFace = ConstructorParameters<typeof SidebarSessionViews>[0];

/**
 * 会话面的替身：判据是「`retain` 是函数」（本 spec 走到的最深处就是它）。
 * @param value - 候选替身。
 * @returns 能不能当 `ISessions` 用。
 */
function isSessionsFace(value: unknown): value is SessionsFace {
  return isObjectLike(value) && typeof Reflect.get(value, "retain") === "function";
}

/**
 * 造一份会话面替身。
 * @param candidate - 候选（只给 `retain`）。
 * @returns 上游 `ISessions` 面。
 * @throws 形状不对。
 */
function sessionsOf(candidate: unknown): SessionsFace {
  if (!isSessionsFace(candidate)) throw new TypeError("[spec] 会话替身缺 retain");
  return candidate;
}

/** 在屏的那个会话。 */
const SESSION = "scope-ledger-probe";

/** 三段观测：装之前 / 装之后（同一份台账实例上读）。卸载之后由用例在 `app.dispose()` 后读同一实例。 */
@Injectable()
class ScopeLog {
  before: SlotScopeAdapter | undefined;

  after: SlotScopeAdapter | undefined;
}

/** 一个能推 key 的 `session` 作用域源（等价于上游 `ui-session` 换选中会话）。 */
@Injectable()
class SessionScopeProbe implements OnInit {
  private binding: StandardSourceBinding = { key: undefined, hooks: {}, keyedHooks: {}, props: {} };

  private readonly listeners = new Set<() => void>();

  readonly current = {
    getSnapshot: () => this.binding,
    subscribe: (listener: () => void): (() => void) => {
      this.listeners.add(listener);
      return () => {
        this.listeners.delete(listener);
      };
    },
  };

  private readonly scopes = inject.optional(SlotScopes);

  private readonly log = inject(ScopeLog);

  /**
   * **上游行那条路**：直连本行 `ctx.slots.installScope`，不经 `SlotScopes` 的任何写入口。
   * @param ctx - 本行 ctx。
   */
  onInit(ctx: Context): void {
    this.log.before = this.scopes?.scopeOf("session");
    const adapter: SlotScopeAdapter = {
      current: this.current,
      bindingSource: () => this.current,
      // 上游 `ui-session` 的 adapter 提供这一位（渲染器要求它，缺了渲染期就抛）；这一层不重排会话内容，直接透传。
      renderArea: (_binding, props) => props.children,
    };
    slotsOfCtx(ctx).installScope("session", adapter);
    this.log.after = this.scopes?.scopeOf("session");
  }

  /**
   * 换一个在屏 key 并通知订阅者。
   * @param key - 新的在屏 key。
   */
  show(key: string | undefined): void {
    this.binding = { ...this.binding, key };
    for (const listener of this.listeners) listener();
  }
}

/**
 * 右栏座位（与真装配同形）：`rightbar` 槽装上游 `RightbarRoot`，`views` 由 `mounted` 驱动。
 *
 * 少了 `mounted` 这一笔，`views.select(undefined)` → `source` 恒空 → `RightbarRoot` 渲染零个会话。
 */
@Injectable()
class RightbarSeatProbe implements OnInit {
  private readonly slots = inject(Slots);

  private readonly row = inject(SidebarRight);

  // `SidebarSessionViews` 只读 `retain()` 的 `ready` 与 `release()`（框架层不认识会话域，红线①）：
  // 替身按这一面造，形状判据见 `sessionsOf`。
  private readonly views = new SidebarSessionViews(
    sessionsOf({ retain: () => ({ ready: Promise.resolve(), release: () => {} }) }),
  );

  onInit(): void {
    this.row.mounted.subscribe(() => this.views.select(this.row.mounted.getSnapshot()));
    this.views.select(this.row.mounted.getSnapshot());
    this.slots.inject("rightbar", () =>
      registerAtRuntime(
        this.slots,
        {
          name: "rightbar",
          children: { "rightbar.session": { kind: "single", scope: "session" } },
          inject: () => ({
            hooks: { views: this.views.source },
            mountView: (reference: Parameters<SidebarSessionViews["mount"]>[0]) =>
              this.views.mount(reference),
          }),
        },
        RightbarRoot,
      ),
    );
  }
}

/**
 * 起一份同款清单：渲染面 + 布局 + 右栏 + 上游那条路装的 `session` adapter。
 * @param extra - 用例自己追加的行（座位探针）。
 * @returns 装配结果与观测面。
 */
async function boot(extra: readonly ProviderEntry[] = []) {
  onTestFinished(installMemoryStorage());
  const app = await bootstrapApplication({
    providers: [
      ConfigFormsInMemory,
      ...provideClientChain(),
      ...provideTheme(),
      ...provideLayout(),
      ...provideSidebarRight(configure(SidebarRightDefault, { onScreenScope: "session" })),
      ScopeLog,
      SessionScopeProbe,
      ...extra,
    ],
    timeoutMs: 60_000,
  });
  // 每会话 store 的默认页由 `defaultSeed` 播种，它要求 guide 类型已注册（真装配里由座位行注册）。
  app.get(SidebarRightTabs).register({ id: "spec-guide", kind: "guide", title: () => "guide" });
  return {
    app,
    scopes: app.get(SlotScopes),
    log: app.get(ScopeLog),
    probe: app.get(SessionScopeProbe),
    mounted: () => app.get(SidebarRight).mounted.getSnapshot(),
  };
}

describe("scope 台账覆盖上游行自己装的 adapter", { timeout: 60_000 }, () => {
  test("直连 installScope 也进台账，行卸载后回到 undefined", async () => {
    const harness = await boot();
    try {
      expect(
        harness.log.before,
        "装之前的台账该是空的：这条用例的前提（否则三段式没有第一段）",
      ).toBeUndefined();
      expect(
        harness.log.after,
        "上游行直连 slots.installScope 装的 adapter 没进台账：scopeOf('session') 空 → mounted 恒空 → 右栏零个会话",
      ).toBeDefined();
    } finally {
      await harness.app.dispose();
    }
    expect(
      harness.scopes.scopeOf("session"),
      "行卸载后台账还留着 adapter：撤销没跟着装它的那一行 fiber（installScope 的撤销语义丢了）",
    ).toBeUndefined();
  });

  test("adapter 的 current 换 key → mounted 跟着变", async () => {
    const harness = await boot();
    try {
      expect(harness.mounted(), "初始没有在屏会话").toBeUndefined();
      harness.probe.show(SESSION);
      expect(harness.mounted(), "adapter 换了 key 而在屏没跟上：台账没覆盖上游行装的那一笔").toBe(
        SESSION,
      );
      harness.probe.show(undefined);
      expect(harness.mounted(), "adapter 变回空而在屏没跟上").toBeUndefined();
    } finally {
      await harness.app.dispose();
    }
  });
});

describe("右栏渲染出在屏会话", { timeout: 60_000 }, () => {
  test("RightbarRoot 渲染出 data-sidebar-right-session", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const container = document.getElementById("root");
    if (container === null) throw new Error("测试夹具缺 #root");
    // `RootStandardFallback`：`AppFrame` 无条件读 `sessions` / `sessionStatus` 两个 root hook，
    // 真装配里由会话域给，框架层只做空投影（`root-standard-fallback.ts`）。
    const harness = await boot([RootStandardFallback, RightbarSeatProbe]);
    let unmount: (() => void) | undefined;
    try {
      harness.probe.show(SESSION);
      unmount = harness.app.get(UiRenderer).mount(container);
      await vi.waitFor(
        () => {
          expect(
            container.querySelectorAll("[data-sidebar-right-session]").length,
            "右栏一个会话都没渲染：在屏链断在台账上（右栏空白的那条症状）",
          ).toBeGreaterThan(0);
        },
        { timeout: 20_000, interval: 20 },
      );
    } finally {
      unmount?.();
      await harness.app.dispose();
    }
  });
});