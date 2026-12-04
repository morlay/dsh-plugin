// 判据：座位注入面（`RightbarSeat` 的 `SidebarRightInjected`）**真的接到控制器**，不是 no-op。
//
// 为什么必须有这条：这两个注入面曾经是 `() => {}`，而 `tabs.entries()` / 渲染全绿——**用户点「全屏」
// 才发现没反应**。no-op 的故障形态是「点了什么都不发生」，任何注册表判据都看不见它。
//
// 断言落点选**契约面**（`ctx.sidebarRight` 的 `commandTarget` / `toggleFullscreen` / `split`）：座位的注入面写的是
// 「`commandTarget()` 取目标 → `toggleFullscreen(target)`」（照上游 `index.ts:227`），所以「这两个方法被调到」
// = 链路通了；至于 `layout.mode` 真的翻没翻，那是上游控制器自己的测试。
import { bootstrapApplication, configure, type App } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import type { SidebarRightInjected } from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/shell/SidebarRight.tsx";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { brandString } from "@deepseek-ai/dsh-brand";
import { isRecord } from "../../__tests__/support/wire.ts";
import { faceOf, methodOf } from "./support/private-face.ts";
import { onTestFinished, vi } from "vitest";
import {
  ConfigFormsInMemory,
  SidebarRight,
  SidebarRightDefault,
  Slots,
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


/**
 * 起装配并拿出「座位行 + 注入面」两样东西。
 * @returns 装配结果、座位行与注入面。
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
  });
  const seats = app.get(RightbarSeats);
  const row = app.get(SidebarRight);
  return { app, seats, row, core: coreOf(row), injected: injectedOf(app, seats) };
}

/** 控制器上本判据打点的那几个方法（`SidebarRightDefault.core`：上游控制器实例）。 */
type CoreFace = Pick<SidebarRight, "split" | "commandTarget" | "toggleFullscreen">;

/**
 * 取 `SidebarRightDefault` 内部的控制器面。
 * @param row - 契约面（`ctx.sidebarRight`）。
 * @returns 控制器面（判过三个方法都在）。
 */
function coreOf(row: SidebarRight): CoreFace {
  const core = faceOf(row, "core", "SidebarRightDefault");
  if (!isCoreFace(core)) {
    throw new Error("SidebarRightDefault.core 不是控制器面：装配实现变了？");
  }
  return core;
}

/**
 * 运行期判控制器面（打点要用它，所以三个方法都得到位）。
 * @param value - `core` 那张表。
 * @returns 是不是控制器面。
 */
function isCoreFace(value: Record<string, unknown>): value is CoreFace {
  return ["split", "commandTarget", "toggleFullscreen"].every(
    (name) => typeof Reflect.get(value, name) === "function",
  );
}

/** 座位注入面里本 spec 用到的那几个成员（上游 `SidebarRightInjected` 的子集）。 */
type SeatFace = Pick<
  SidebarRightInjected,
  "splitPane" | "toggleFullscreen" | "reportAutoFullscreen" | "measureRoom"
>;

/**
 * 座位注册出来的注入面（`RightbarSeat` 拿到的 `SidebarRightInjected`）。
 *
 * 走**公共面**取：`slots.entries('rightbar.session')[0].inject` 就是上游渲染器每次渲染时调的那个工厂
 * （`StoredEntry.inject` 的入参被类型擦成 `never[]`，所以按渲染器的方式 `Reflect.apply`）。
 * @param app - 装配结果。
 * @param seats - 座位行（它注册了 `rightbar.session`）。
 * @returns 注入面（判过成员再交出去）。
 */
function injectedOf(app: App, seats: RightbarSeats): SeatFace {
  const entries = app.get(Slots).entries("rightbar.session");
  if (entries.length === 0) throw new Error("rightbar.session 座位没注册：RightbarSeats 没装上？");
  const inject = entries[0]?.inject;
  if (inject === undefined) throw new Error("rightbar.session 注册项缺 inject 工厂");
  const face: unknown = Reflect.apply(inject, seats, [SessionId(SESSION)]);
  if (!isRecord(face)) throw new Error("座位注入面不是一张表");
  return seatFaceOf(face);
}

/**
 * 把座位注入面按本 spec 用到的四个成员收窄一次（缺一个就抛）。
 * @param face - `inject(...)` 的返回值。
 * @returns 注入面。
 */
function seatFaceOf(face: Record<string, unknown>): SeatFace {
  const splitPane: unknown = face.splitPane;
  const toggleFullscreen: unknown = face.toggleFullscreen;
  const reportAutoFullscreen: unknown = face.reportAutoFullscreen;
  const measureRoom: unknown = face.measureRoom;
  if (
    typeof splitPane !== "function" ||
    typeof toggleFullscreen !== "function" ||
    typeof reportAutoFullscreen !== "function" ||
    typeof measureRoom !== "function"
  ) {
    throw new Error("座位注入面不完整：`splitPane` / `toggleFullscreen` / `reportAutoFullscreen` / `measureRoom` 都得在");
  }
  return {
    splitPane: (paneId) => {
      splitPane(paneId);
    },
    toggleFullscreen: () => {
      toggleFullscreen();
    },
    reportAutoFullscreen: (value) => {
      reportAutoFullscreen(value);
    },
    measureRoom: (rule) => {
      measureRoom(rule);
    },
  };
}

/** 一个命令目标（上游 `SidebarRightTarget`）：只造本判据读的两个字段，其余按类型给 `undefined`。 */
type SidebarRightTarget = NonNullable<ReturnType<SidebarRight["commandTarget"]>>;

/**
 * 造一个命令目标。
 * @param sessionId - 会话 id。
 * @param paneId - 分栏 id。
 * @returns 上游要的目标面。
 */
function targetOf(sessionId: string, paneId: string): SidebarRightTarget {
  return {
    sessionId: SessionId(sessionId),
    paneId: brandString<SidebarRightTarget["paneId"]>(paneId),
    host: "dock",
    tabId: undefined,
    occurrence: undefined,
    navigationRevision: undefined,
  };
}

describe("右栏座位的注入面", { timeout: 60_000 }, () => {
  test("toggleFullscreen：先取 commandTarget，再交给控制器", async () => {
    const { app, core, injected } = await mount();
    try {
      const target = targetOf(SESSION, "dock-1");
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
      // host 是 `SidebarRightDefault` 传给控制器工厂的那个对象（私有，运行期可读；判过形状再调）。
      const host = faceOf(row, "host", "SidebarRightDefault");
      const autoFullscreen = methodOf(host, "autoFullscreen", "SidebarRightDefault.host");
      expect(Reflect.apply(autoFullscreen, host, []), "初始值应当是 false（座位还没上报）").toBe(
        false,
      );
      injected.reportAutoFullscreen(true);
      expect(
        Reflect.apply(autoFullscreen, host, []),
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
      // 四个面都在 `SidebarRightDefault` 上（`surfaceOf` / `measureRoom` 是我们那层扩展，`factory` 是私有的）：
      // 按名字取出来、判过可调用再用。
      const surfaceOf = methodOf(row, "surfaceOf", "SidebarRightDefault");
      const measureRoom = methodOf(row, "measureRoom", "SidebarRightDefault");
      const factory = faceOf(row, "factory", "SidebarRightDefault");
      const show = methodOf(factory, "show", "SidebarRightDefault.factory");
      /**
       * 把一个会话备成「可分的单 pane」并切到在屏，然后按它的分栏规则试着 split。
       * @param sessionId - 会话 id。
       * @param allow - 该会话的分栏规则返回值。
       * @returns `split()` 的结果。
       */
      const splitWith = (sessionId: string, allow: boolean): unknown => {
        const surface = faceOf(
          { surface: Reflect.apply(surfaceOf, row, [sessionId]) },
          "surface",
          "SidebarRightDefault.surfaceOf",
        );
        const actions = faceOf(surface, "actions", "surface");
        const open = methodOf(actions, "open", "surface.actions");
        const setExpanded = methodOf(actions, "setExpanded", "surface.actions");
        // 初始 surface 是「折叠、一个空 pane」：先 materialize 再展开，`split` 才有可分的 pane。
        Reflect.apply(open, actions, [sessionId]);
        Reflect.apply(setExpanded, actions, [sessionId, true]);
        // `split` 读 `mounted`（在屏会话）：切到它。
        Reflect.apply(show, factory, [sessionId]);
        Reflect.apply(measureRoom, row, [sessionId, () => allow]);
        return row.split();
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
      injected.splitPane(brandString<Parameters<SidebarRight["split"]>[0] & string>("dock-2"));
      expect(split, "注入面是 no-op：点「分栏」不会有任何反应").toHaveBeenCalledWith("dock-2");
    } finally {
      await app.dispose();
    }
  });
});
