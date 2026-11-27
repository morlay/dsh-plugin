// 判据：右栏的 tab 状态**按会话**、且**跨装配可恢复**（关掉再打开 / 换窗口的恢复路径真的接上了）。
//
// 咬的是什么：会话级 surface 只在被需要时建、`adopt` 给控制器之后就没人管——那种写法下
// ①「切走再切回」靠的是同一个 Map 里还留着实例，② 后台会话根本没有落点，③ 布局从来不写盘。
// 现在三件事都必须成立，缺一条就说明座位行又只服务了「在屏那一个会话」。
//
// 环境隔离靠 `installMemoryStorage()`（每个用例一份独立内存表并还原原属性，与产品里 `bootstrapClient`
// 装的那层 shim 同一个模块），**不要** `localStorage.clear()`——那会把别人的状态一起清掉。
// 会话目录用 `MockHost` 给（只换传输那一端）：切会话时座位行会让 `SidebarSessionViews` 去 `retain`
// 那个会话，目录里没有它就是一条 `sessions.retain: unknown session` 的错——夹具造假会掩盖真错。
import { bootstrapApplication, configure, without } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished, vi } from "vitest";
import { createSidebarRightStore } from "@deepseek-ai/dsh-client-ui-sidebar-right/src/client/stores.ts";
import {
  ConfigFormsInMemory,
  installMemoryStorage,
  provideClientChain,
  provideLayout,
  provideSidebarRight,
  provideTheme,
  SidebarRight,
  SidebarRightDefault,
  type SidebarRightRow,
} from "@morlay/zephyr-app/client";
import { MockHost, MockHostTransport } from "@morlay/zephyr-app/testing";
import {
  ProjectionsDefault,
  provideSessionShell,
  provideSessionStatusUi,
  provideSessions,
} from "../index.ts";
import { RightbarSeats } from "../shell/rightbar-seats.ts";

/**
 * 控制器上的「按会话读/开 tab」两面（上游 `SidebarRightController` 的成员，我们的契约只声明调用面，
 * 这两个是 Tab 域的路径，所以按运行期形状取——与本目录 `rightbar-injected.spec.dom.ts` 同一写法）。
 */
interface PerSessionTabs {
  tabsIn(sessionId: string): readonly { readonly kind: string; readonly contentId: string }[];
  openTabIn(sessionId: string, kind: string): void;
}

/** 两个会话 id（各自一份 surface）。 */
const A = "rightbar-tabs-a";

const B = "rightbar-tabs-b";

/**
 * 起装配，取出右栏行、切换在屏会话的口，以及 console 上收到的错误/警告。
 *
 * `factory.show` 是 `SidebarRightDefault` 的私有实现；切换在屏会话在产品里由 session 作用域 adapter 驱动，
 * 而本判据只关心「按会话分家」，所以按运行期形状取它（与本目录 `rightbar-injected.spec.dom.ts` 同一写法）。
 * @returns 行、切换口与日志。
 */
async function mount() {
  onTestFinished(installMemoryStorage());
  const logs: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
  const host = new MockHost({
    "session/list": () => ({
      ok: true,
      value: {
        items: [
          { sessionId: A, title: "会话 A", updatedAt: 0 },
          { sessionId: B, title: "会话 B", updatedAt: 0 },
        ],
      },
    }),
  });
  const app = await bootstrapApplication({
    providers: [
      ConfigFormsInMemory,
      ...provideClientChain(),
      ...provideTheme(),
      ...provideLayout(),
      { provide: MockHost, useValue: host },
      MockHostTransport,
      ...provideSessionStatusUi(),
      ...provideSessions(without(ProjectionsDefault)),
      ...provideSessionShell(),
      ...provideSidebarRight(configure(SidebarRightDefault, { onScreenScope: "session" })),
      RightbarSeats,
    ],
    timeoutMs: 60_000,
  } as never);
  // 会话目录是首帧请求拉回来的（微任务级）：切会话前等它落地，否则 `retain` 找不到那个会话。
  await new Promise((resolve) => setTimeout(resolve, 0));
  const row = app.get(SidebarRight) as unknown as SidebarRightRow & PerSessionTabs;
  const factory = (row as unknown as { factory: { show(id: string | undefined): void } }).factory;
  return { app, row, logs, show: (id: string) => factory.show(id) };
}

describe("右栏 tab 状态按会话", { timeout: 60_000 }, () => {
  test("两个会话各开各的 tab；切走再切回，布局还是原来那一份", async () => {
    const { app, row, logs, show } = await mount();
    try {
      const first = row.surfaceOf(A);
      const second = row.surfaceOf(B);
      expect(first, "surfaceOf 没给 surface：会话级 store 根本没建").toBeDefined();
      expect(second, "surfaceOf 没给 surface：会话级 store 根本没建").toBeDefined();
      // A：展开（空列会 settle 出一页默认页），再开一条 content tab。
      first?.actions.setExpanded(A, true);
      first?.actions.openContent(
        A,
        { kind: "probe", contentId: "sidebar://probe/one", title: "probe" },
        () => {},
      );
      // B：走**控制器**那条路（`openTabIn` 只在会话的 store 被 adopt 过时才有落点）。
      row.openTabIn(B, "guide");
      const inA = row.tabsIn(A).map((tab) => tab.contentId);
      const inB = row.tabsIn(B).map((tab) => tab.contentId);
      expect(inA, "A 的 content tab 丢了").toContain("sidebar://probe/one");
      expect(
        inB.length,
        "后台会话开不出 tab：openTabIn 没有落点（surface 没被 adopt）",
      ).toBeGreaterThan(0);
      expect(inA.join("|"), "两个会话的 tab 串到一起了").not.toBe(inB.join("|"));
      // 切走再切回：surface 必须是**同一个实例**（不是重建后从零开始）。
      show(B);
      show(A);
      expect(row.surfaceOf(A), "切回来拿到的是另一个 surface：切走时状态被丢了").toBe(first);
      expect(
        row.tabsIn(A).map((tab) => tab.contentId),
        "切走再切回后 A 的 tab 变了",
      ).toEqual(inA);
      expect(
        logs.join("\n"),
        "切会话时座位行 retain 了一个会话目录里没有的 id：夹具与产品不一致（上面已用 MockHost 给目录）",
      ).not.toContain("sessions.retain");
    } finally {
      await app.dispose();
    }
  });

  test("布局写盘，且能被**下一个** store 句柄读回（关掉再打开 / 换窗口的恢复路径）", async () => {
    const { app, row } = await mount();
    try {
      row.surfaceOf(A)?.actions.setExpanded(A, true);
      // 页面 tab（contentId = `sidebar://<kind>`）才会被恢复：content tab 是窗口内的临时实例，恢复时按上游规则剔除。
      row.openTabIn(A, "guide");
      // 恢复路径就是座位行依赖的那个工厂：`createSidebarRightStore(seed).create(scopeKey)` 读盘。
      const restored = createSidebarRightStore(() => ({ kind: "guide", title: "右栏" })).create(A);
      const saved = restored.getSnapshot().bySession[A];
      expect(
        saved,
        "换个句柄读同一会话读不到任何布局：布局没写盘（readSidebarLayout 没接上）",
      ).toBeDefined();
      const kinds = Object.values(saved?.layout.tabs ?? {}).map((tab) => tab.kind);
      expect(kinds, "写盘的不是当前布局：恢复出来的 tab 集合里没有 guide").toContain("guide");
    } finally {
      await app.dispose();
    }
  });
});
