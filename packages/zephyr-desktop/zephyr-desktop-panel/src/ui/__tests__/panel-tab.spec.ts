// @vitest-environment happy-dom
// 桌面浏览器面板的**三段式**判据：类型 / guide 入口 / **打开路径**。
//
// 守的是「注册了 ≠ 用户点得到」：`tabs.entries()` 绿只说明类型注册了；guide 页的入口只来自
// `register` 里显式写的 `guide`（上游 `tab-registry.ts:409-411`，注释是 `Omit to stay off it`）；
// 而**打开路径**（guide 项或某处 `openTab(id)`）两样都没有时，这一页永远打不开——比「没入口」更彻底。
//
// 本包还有一条宿主前提：没有 `__DSH_BROWSER_PANE__`（非桌面宿主）时**不注册**——正文只会是空占位页。
import { bootstrapApplication } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import {
  ConfigFormsInMemory,
  SidebarRightTabs,
  SidebarRightTabsDefault,
  provideClientChain,
  provideTheme,
} from "@morlay/zephyr-app/client";
import type { BrowserPaneBridgeLike } from "../panel-bridge.ts";
import { DesktopPanelTab } from "../panel-tab.ts";
import { PANEL_ID } from "../panel-slots.ts";

/** 最小桥：本判据只看「有没有」，调用一律空实现。 */
const BRIDGE: BrowserPaneBridgeLike = {
  open: async () => undefined,
  bounds: async () => undefined,
  navigate: async () => ({ ok: true }),
  close: async () => undefined,
  state: async () => undefined,
  subscribe: () => () => {},
};

/**
 * 起一棵只装注册表的装配（桥由调用方在 bootstrap 之前摆好）。
 * @returns 装好的应用。
 */
async function mountRegistry() {
  return await bootstrapApplication({
    providers: [
      ConfigFormsInMemory,
      ...provideClientChain(),
      ...provideTheme(),
      SidebarRightTabsDefault,
      DesktopPanelTab,
    ],
    timeoutMs: 60_000,
  } as never);
}

describe("桌面浏览器面板的注册", { timeout: 60_000 }, () => {
  test("kind/key 是上游那个 `browser`：换成包名就继承不到 ⌘T / guide 文案 / locale", () => {
    expect(PANEL_ID).toBe("browser");
  });

  test("没有桥（非桌面宿主）：这一页不注册", async () => {
    const app = await mountRegistry();
    try {
      expect(
        app.get(SidebarRightTabs).entries().map((entry) => entry.id),
        "非桌面宿主也注册了：守卫漏了——这一页没有网页容器，只会是空占位页",
      ).not.toContain(PANEL_ID);
    } finally {
      await app.dispose();
    }
  });

  test("有桥（桌面宿主）：类型 + guide 入口都在", async () => {
    (globalThis as { __DSH_BROWSER_PANE__?: BrowserPaneBridgeLike }).__DSH_BROWSER_PANE__ = BRIDGE;
    const app = await mountRegistry();
    try {
      const tabs = app.get(SidebarRightTabs);
      expect(
        tabs.entries().map((entry) => entry.id),
        "类型没注册上：DesktopPanelTab.onInit 没跑（或有桥时守卫误挡）",
      ).toContain(PANEL_ID);
      expect(
        tabs.face.guide().map((box) => box.providerId),
        "没有打开路径：guide 缺这一项，而全仓没有 openTab(PANEL_ID)——这一页永远打不开",
      ).toContain(PANEL_ID);
    } finally {
      delete (globalThis as { __DSH_BROWSER_PANE__?: BrowserPaneBridgeLike }).__DSH_BROWSER_PANE__;
      await app.dispose();
    }
  });
});
