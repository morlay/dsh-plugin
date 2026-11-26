// 右栏面板的 **tab 类型**注册：上游右栏行的标签条读它自己的注册表
// （`ctx.sidebarRightTabs`）——没有这一条，正文注册在 `sidebar.right.pane.tab` 上也不会出现。
//
// 两段式是上游的固定形状：类型（这里是） + 正文（`DesktopPanelView`），两者用同一个 `id`/`key` 配对。
//
// **kind/key 沿用上游 `ui-sidebar-browser` 的 `browser`**（见 `panel-slots.ts`）：差别只在载体——
// 上游把网页画在渲染进程里（`<webview>` / iframe），本包把容器放在壳主进程（`WebContentsView`），
// 浏览器半只经 `__DSH_BROWSER_PANE__` 发意图。用户看到的是同一个「浏览器」入口。
import { Injectable, inject, type OnInit } from "@morlay/zephyr";
import { SidebarRightTabs } from "@morlay/zephyr-app/client";
import { browserPaneOf } from "./panel-bridge.ts";
import { PANEL_ID } from "./panel-slots.ts";

/** 右栏里那一页的 tab 类型。 */
@Injectable()
export class DesktopPanelTab implements OnInit {
  private readonly tabs = inject(SidebarRightTabs);

  onInit(): void {
    // **没有桥就不注册**：非桌面宿主里这一页的正文只会是空占位矩形（`DesktopPanelBody` 四处
    // `bridge === undefined` 早退），注册它等于开一个永远空着的页面——没有消费方的能力不要开口。
    if (browserPaneOf() === undefined) return;
    this.tabs.register({
      id: PANEL_ID,
      kind: PANEL_ID,
      // `extension`：外部类型默认档，与上游各 tab 同档（同档不同 kind 可以共存）。
      priority: "extension",
      // 文案先直写：本包只有这一处界面文案，不引字典（引了就要维护 8 个语种的空壳）。
      title: () => "桌面浏览器",
      // **guide 入口是本页唯一的打开路径**：省略 `guide` 就等于「不上 guide 页」（上游
      // `tab-registry.ts:409-411` 的 `guideEntries` 只来自 `definition.guide`），而全仓没有一处
      // `openTab(PANEL_ID)`——两样都没有就是死页（注册了但永远打不开）。
      // `order` 排在 session-mode 那一页（40）之后；上游的几档是 files 10 / terminal 20 / browser 30。
      guide: [
        {
          id: "panel",
          // 与上游浏览器页同档（上游的几档是 files 10 / terminal 20 / browser 30；session-mode 是 40）。
          order: 30,
          title: () => "桌面浏览器",
          description: () => "在壳的主进程里打开的浏览器：网页由原生 view 承载，只有桌面形态可用。",
        },
      ],
    });
  }
}
