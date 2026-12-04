// 判据：**渲染期建 surface 不得写「在屏」源**。
//
// 咬的是真机那条 React 警告：`Cannot update a component (RightbarRoot) while rendering a
// different component (SessionEntry)`。链路是渲染期 `standardKit` → `host.storeOf` → 上游
// `store.create(key)` → `adopt`；`adopt` 本该只做「记下这份 store + 订阅同步」，我们多写了一次
// `show(sessionId)`，于是同一个渲染里 `mounted` 的 uSES 订阅者（`RightbarRoot`）被同步通知。
//
// 断言只看**快照不变**：真机里被写坏的是那张 uSES 源，而它就是我们 `mounted` 的那份 observable。
// 不起 React 也能咬住——写坏了源和写坏了 React 是同一件事的因与果。
import { bootstrapApplication, configure, inject, Injectable } from "@morlay/zephyr";
import type { StandardSourceBinding } from "@deepseek-ai/dsh-client-ui-slots/client";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import {
  ConfigFormsInMemory,
  installMemoryStorage,
  provideClientChain,
  provideLayout,
  provideSidebarRight,
  provideTheme,
  SidebarRight,
  SidebarRightDefault,
  SidebarRightTabs,
  Slot,
  SlotContribution,
  type Slots,
} from "../../index.ts";
import { provideAbsentScope } from "../../../testing/absent-scope.ts";
import { callableOf } from "../../shape.ts";

/** 被建 surface 的那个 owner 键（框架只当字符串透传，见 `SessionKey`）。 */
const OWNER = "surface-adopt-probe";

/** 测试要的那几个面：契约上的 `mounted`，以及只在本层段声明过的 `surfaceOf`。 */
interface RowFace {
  readonly mounted: { getSnapshot(): unknown };
  surfaceOf(owner: string): unknown;
}

/**
 * 右栏行的那一面：`mounted` 在契约上，`surfaceOf` 只在实现类上（本层段声明的）——按名字取。
 * @param row - `app.get(SidebarRight)` 拿到的契约实例（运行期是实现类）。
 * @returns 测试要的面。
 * @throws 运行期那份不是实现类（没有 `surfaceOf`）。
 */
function rowFaceOf(row: SidebarRight): RowFace {
  const surfaceOf = callableOf(row, "surfaceOf");
  if (surfaceOf === undefined) throw new Error("[spec] 右栏行没有 surfaceOf（不是实现类？）");
  return { mounted: row.mounted, surfaceOf: (owner: string): unknown => surfaceOf(owner) };
}

/**
 * 起最小装配：渲染面 + 右栏行 + 空 session adapter。
 *
 * `provideAbsentScope()` 让 `session` 作用域有 adapter（`key: undefined`）：于是「在屏」的真值是空，
 * 而 `adopt` 里那句 `show(owner)` 会把它写成 owner——两条来源一分叉，写入立刻可见。
 * @returns 装配结果与右栏面。
 */
async function mount() {
  onTestFinished(installMemoryStorage());
  const app = await bootstrapApplication({
    providers: [
      ConfigFormsInMemory,
      ...provideClientChain(),
      ...provideTheme(),
      ...provideLayout(),
      ...provideSidebarRight(configure(SidebarRightDefault, { onScreenScope: "session" })),
      ...provideAbsentScope(),
    ],
    timeoutMs: 60_000,
  });
  // 新会话的布局由 `defaultSeed` 播种，它要求 guide 类型已注册（真装配里由座位行注册）。
  app.get(SidebarRightTabs).register({ id: "spec-guide", kind: "guide", title: () => "guide" });
  return { app, row: rowFaceOf(app.get(SidebarRight)) };
}

describe("渲染期建 surface 不写「在屏」源", { timeout: 60_000 }, () => {
  test("surfaceOf 前后 mounted 快照不变（adopt 不报在屏）", async () => {
    const { app, row } = await mount();
    try {
      const before = row.mounted.getSnapshot();
      const surface = row.surfaceOf(OWNER);
      expect(surface, "surfaceOf 没建出 surface：这条用例就没咬到 adopt").toBeDefined();
      expect(
        row.mounted.getSnapshot(),
        "建 surface 时把在屏源写掉了：渲染期 adopt 通知了 mounted 的订阅者（真机那条 'Cannot update … while rendering'）",
      ).toBe(before);
    } finally {
      await app.dispose();
    }
  });
});

/** 可变 `session` adapter 的口子：用例自己推 key，观察 `mounted` 跟不跟。 */
@Injectable()
class ProbeScope {
  /** 当前绑定（`key` 就是「哪个资源在屏」）。 */
  private binding: StandardSourceBinding = { key: undefined, hooks: {}, keyedHooks: {}, props: {} };

  private readonly listeners = new Set<() => void>();

  /** adapter 的 `current`（同一个对象供 `current` / `bindingSource` 两处用）。 */
  readonly current = {
    getSnapshot: (): StandardSourceBinding => this.binding,
    subscribe: (listener: () => void): (() => void) => {
      this.listeners.add(listener);
      return () => {
        this.listeners.delete(listener);
      };
    },
  };

  /**
   * 换一个在屏 key 并通知订阅者（等价于上游 `ui-session` 换选中会话）。
   * @param key - 新的在屏 key。
   */
  show(key: string | undefined): void {
    this.binding = { ...this.binding, key };
    for (const listener of this.listeners) listener();
  }
}

/** 装一个**可变**的 `session` adapter（不装 `provideAbsentScope`，否则同 scope 撞 already installed）。 */
@Slot({})
class ProbeSessionScope extends SlotContribution {
  private readonly probe = inject(ProbeScope);

  slotScope(): Readonly<Record<string, Parameters<Slots["installScope"]>[1]>> {
    const adapter: Parameters<Slots["installScope"]>[1] = {
      current: this.probe.current,
      bindingSource: () => this.probe.current,
    };
    return { session: adapter };
  }
}

describe("在屏仍由 adapter 的 current 驱动", { timeout: 60_000 }, () => {
  test("adapter 换 key → mounted 跟着变（删掉 adopt 里的 show 没丢在屏）", async () => {
    onTestFinished(installMemoryStorage());
    const app = await bootstrapApplication({
      providers: [
        ConfigFormsInMemory,
        ...provideClientChain(),
        ...provideTheme(),
        ...provideLayout(),
        ...provideSidebarRight(configure(SidebarRightDefault, { onScreenScope: "session" })),
        ProbeScope,
        ProbeSessionScope,
      ],
      timeoutMs: 60_000,
    });
    app.get(SidebarRightTabs).register({ id: "spec-guide", kind: "guide", title: () => "guide" });
    const probe = app.get(ProbeScope);
    const row = rowFaceOf(app.get(SidebarRight));
    try {
      expect(
        row.mounted.getSnapshot(),
        "初始没有在屏资源时 mounted 该是 undefined",
      ).toBeUndefined();
      probe.show(OWNER);
      expect(
        row.mounted.getSnapshot(),
        "adapter 换了 key 而 mounted 没跟上：在屏这条链断了（adopt 删 show 之后必须由 adapter 驱动）",
      ).toBe(OWNER);
      probe.show(undefined);
      expect(row.mounted.getSnapshot(), "adapter 变回空而 mounted 没跟上").toBeUndefined();
    } finally {
      await app.dispose();
    }
  });
});