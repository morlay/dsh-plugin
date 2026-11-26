// @vitest-environment happy-dom
// 判据：座位注入面（`RightbarSeat` 的 `SidebarRightInjected`）**真的接到控制器**，不是 no-op。
//
// 为什么必须有这条：这两个注入面曾经是 `() => {}`，而 `tabs.entries()` / 渲染全绿——**用户点「全屏」
// 才发现没反应**。no-op 的故障形态是「点了什么都不发生」，任何注册表判据都看不见它。
//
// 断言落点选 `core`（`SidebarRightDefault` 内部的控制器）：座位的注入面写的是
// 「`commandTarget()` 取目标 → `toggleFullscreen(target)`」（照上游 `index.ts:227`），
// 所以「core 的两个方法被调到」= 链路通了；至于 `layout.mode` 真的翻没翻，那是上游控制器自己的测试。
import { bootstrapApplication, configure } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished, vi } from "vitest";
import {
  ConfigFormsInMemory,
  SidebarRight,
  SidebarRightDefault,
  installMemoryStorage,
  provideClientChain,
  provideLayout,
  provideSidebarRight,
  provideTheme,
} from "@morlay/zephyr-app/client";
import { provideSessionShell, provideSessionStatusUi, provideSessions } from "../index.ts";
import { RightbarSeats } from "../shell/rightbar-seats.ts";

/**
 * 本 spec 的会话 id 前缀（**额外保险**，不是主要隔离手段）。
 *
 * 右栏布局会持久化到 localStorage（上游 `dsh.sidebar-right.v1.<sessionId>`）。主要隔离是 `mount()` 里那行
 * `installMemoryStorage()`——它给每个用例一份**独立**的内存表并还原原属性（也就是产品里 `bootstrapClient`
 * 装的那层 shim）。前缀兜住「万一某个用例忘了装」：别人的 `s1` 与本 spec 的 id 撞不上。
 * **不要 `localStorage.clear()`**：那会把别人写的状态一起清掉，还掩盖它们的问题。
 */
const SESSION = "rightbar-injected";

/** 控制器上的那两个方法（`SidebarRightDefault.core`）：本判据的观测点。 */
interface CoreSpy {
  commandTarget(): unknown;
  toggleFullscreen(target: unknown): void;
  split(paneId?: string): unknown;
}

/**
 * 起装配并拿出「座位注入面 + 控制器」两样东西。
 * @returns 注入面与控制器（core）。
 */
async function mount() {
  // **环境和产品一致**：产品里 `bootstrapClient` 先 `installStorageShim()`，所以 `localStorage` 一直是 shim；
  // 测试不装就会落到 happy-dom 的原生 `localStorage`——那是**跨用例共享**的，右栏布局的持久化会跨装配泄漏
  // （症状：第二次装配读到上一次的 `layout` / `minted`）。这里用纯内存版并还原，每个用例一份独立表。
  onTestFinished(installMemoryStorage());
  const app = await bootstrapApplication({
    providers: [
      ConfigFormsInMemory,
      ...provideClientChain(),
      ...provideTheme(),
      ...provideLayout(),
      ...provideSessions(),
      ...provideSessionStatusUi(),
      // `uiSession`（`SessionLayout`）：状态行要它。
      ...provideSessionShell(),
      ...provideSidebarRight(configure(SidebarRightDefault, { onScreenScope: "session" })),
      RightbarSeats,
    ],
    timeoutMs: 60_000,
  } as never);
  const seats = app.get(RightbarSeats);
  const row = app.get(SidebarRight) as unknown as { readonly core: CoreSpy };
  // `injected()` 是 private：本判据要看的就是注入面本身，按运行期形状取（只此一处断言）。
  const injected = (
    seats as unknown as {
      injected(): {
        splitPane(paneId: string): void;
        toggleFullscreen(): void;
        reportAutoFullscreen(value: boolean): void;
      };
    }
  ).injected();
  return { app, core: row.core, row, injected };
}

describe("右栏座位的注入面", { timeout: 60_000 }, () => {
  test("toggleFullscreen：先取 commandTarget，再交给控制器", async () => {
    const { app, core, injected } = await mount();
    try {
      const target = { sessionId: SESSION, paneId: "dock-1" };
      vi.spyOn(core, "commandTarget").mockReturnValue(target);
      const toggle = vi.spyOn(core, "toggleFullscreen").mockImplementation(() => {});
      injected.toggleFullscreen();
      expect(toggle, "注入面是 no-op：点「全屏」不会有任何反应").toHaveBeenCalledTimes(1);
      expect(toggle, "传错目标：控制器拿不到当前命令目标").toHaveBeenCalledWith(target);
    } finally {
      await app.dispose();
    }
  });

  test("没有命令目标时不动控制器", async () => {
    const { app, core, injected } = await mount();
    try {
      vi.spyOn(core, "commandTarget").mockReturnValue(undefined);
      const toggle = vi.spyOn(core, "toggleFullscreen").mockImplementation(() => {});
      injected.toggleFullscreen();
      expect(
        toggle,
        "目标为空还去切全屏：上游 toggleFullscreen 会抛/静默错",
      ).not.toHaveBeenCalled();
    } finally {
      await app.dispose();
    }
  });

  test("reportAutoFullscreen：写进 host，控制器读得到（不是 no-op）", async () => {
    const { app, row, injected } = await mount();
    try {
      // host 是 `SidebarRightDefault` 传给控制器工厂的那个对象（私有，运行期可读）。
      const host = (row as unknown as { host: { autoFullscreen(): boolean } }).host;
      expect(host.autoFullscreen(), "初始值应当是 false（座位还没上报）").toBe(false);
      (injected as unknown as { reportAutoFullscreen(value: boolean): void }).reportAutoFullscreen(
        true,
      );
      expect(
        host.autoFullscreen(),
        "注入面是 no-op：控制器读到的 autoFullscreen 永远是 false",
      ).toBe(true);
    } finally {
      await app.dispose();
    }
  });

  test("measureRoom：规则说不放不下时 split 真的不生效（对照组：允许时生效）", async () => {
    // **同一个装配、两个会话**，只差规则。实测：同一用例里连开两次 `bootstrapApplication`，
    // 第二次的 `split()` 一律返回 `undefined`（伴随 `sessions.retain: unknown session`），
    // 那样「undefined」就分不清是规则挡的还是装配挡的——所以对照组必须在同一棵树里、换会话而不是换树。
    // 判据只造 `split` 读的那几个字段（上游 `service.ts:788-802`）：surface 的 layout 里有 docked pane。
    const { app, row } = await mount();
    try {
      const owner = row as unknown as {
        surfaceOf(id: string): {
          actions: { open(id: string): void; setExpanded(id: string, on: boolean): void };
        };
        measureRoom(id: string, rule: (paneId: string) => boolean): void;
        split(paneId?: string): unknown;
        factory: { show(id: string | undefined): void };
      };
      /**
       * 把一个会话备成「可分的单 pane」并切到在屏，然后按它的分栏规则试着 split。
       * @param sessionId - 会话 id。
       * @param allow - 该会话的分栏规则返回值。
       * @returns `split()` 的结果。
       */
      const splitWith = (sessionId: string, allow: boolean): unknown => {
        const surface = owner.surfaceOf(sessionId);
        // 初始 surface 是「折叠、一个空 pane」：先 materialize 再展开，`split` 才有可分的 pane。
        surface.actions.open(sessionId);
        surface.actions.setExpanded(sessionId, true);
        // `split` 读 `mounted`（在屏会话）：切到它。
        owner.factory.show(sessionId);
        owner.measureRoom(sessionId, () => allow);
        return owner.split();
      };

      expect(
        splitWith(`${SESSION}-allow`, true),
        "对照组失败：规则允许时分栏应当真的建出一个 pane（否则下面那条 undefined 说明不了问题）",
      ).toBeDefined();
      expect(
        splitWith(`${SESSION}-deny`, false),
        "规则说不放不下、分栏却发生了：measureRoom 没写进 rooms 表（窄栏会硬分出一个挤扁的格子）",
      ).toBeUndefined();
    } finally {
      await app.dispose();
    }
  });

  test("splitPane：直接转给控制器的 split", async () => {
    const { app, core, injected } = await mount();
    try {
      const split = vi.spyOn(core, "split").mockImplementation(() => undefined);
      injected.splitPane("dock-2");
      expect(split, "注入面是 no-op：点「分栏」不会有任何反应").toHaveBeenCalledWith("dock-2");
    } finally {
      await app.dispose();
    }
  });
});
