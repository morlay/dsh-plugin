// 面板与**壳**之间的那张面：`__DSH_BROWSER_PANE__`（preload 暴露，只转发 IPC）。
//
// 这里**没有任何判据**：协议白名单、单实例、权限、生命周期都在壳的主进程那一侧。本包只做两件事——
// 把意图发过去（开 / 摆位置 / 导航 / 关），把状态收回来（`subscribe` 是唯一来源，本包不自己推导 url）。
//
// **这张面就是"不用 `<webview>`"的那一半**：上游 `ui-sidebar-browser` 的 Electron 路径在渲染进程里建
// `<webview>` tag（要 `webviewTag: true`），而我们已建的是「主进程 `WebContentsView` + 独立 session 分区
// + 权限全拒 + 无 preload」。两者是**架构冲突**，不是实现不同——接过去就等于放弃已经做好的隔离面。
// 取舍见 `../../.agents/designs/20261126-地址栏沿用上游chrome.md`。

import { isObjectLike, propertyOf } from "./shape.ts";

/**
 * 一次量出来的盒子（`DOMRect` 的子集：本包只读这四个数）。
 *
 * 声明成子集而不是 `DOMRect`：`getBoundingClientRect` 的真实返回是 `DOMRect`（超集，可直接传），
 * 而测试给一个 `{ x, y, width, height }` 的结构化替身也合法——判据本来就只有这四个数。
 */
export interface PaneBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 面板在窗口坐标系里占的矩形（与壳的 `PaneRect` 同一个形状：两个包不互相依赖，各写一份）。 */
export interface PaneRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 主框架加载失败（与壳的 `PaneLoadError` 同一个形状）。 */
export interface PaneLoadError {
  readonly code: number | undefined;
  readonly description: string | undefined;
}

/** 面板此刻的样子（**只有主进程知道**：本包只显示它推来的值）。 */
export interface PaneState {
  readonly url: string;
  readonly title: string;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly loading: boolean;
  readonly error: PaneLoadError | undefined;
}

/** 一次状态推送。 */
export interface PaneChange {
  readonly id: string;
  readonly state: PaneState | undefined;
}

/** preload 桥的形状（`window.__DSH_BROWSER_PANE__`）。 */
export interface BrowserPaneBridgeLike {
  open(input: {
    readonly id: string;
    readonly url?: string;
    readonly bounds: PaneRect;
  }): Promise<unknown>;
  bounds(id: string, bounds: PaneRect): Promise<unknown>;
  navigate(id: string, url: string): Promise<unknown>;
  close(id: string): Promise<unknown>;
  state(id: string): Promise<unknown>;
  subscribe(listener: (change: PaneChange) => void): () => void;
}

/**
 * 判据：值能不能当「带桥的宿主」用（`__DSH_BROWSER_PANE__` 这一格在，或者本来就是普通对象）。
 * @param value - `globalThis` 或替身。
 * @returns 能不能当宿主。
 */
function isBridgeHost(value: unknown): value is { readonly __DSH_BROWSER_PANE__?: BrowserPaneBridgeLike } {
  return isObjectLike(value);
}

/**
 * 取桥宿主（页面侧是 `globalThis`，用例里是替身）。
 * @param value - `globalThis` 或替身。
 * @returns 宿主面。
 * @throws 它不是对象。
 */
function bridgeHostOf(value: unknown): { readonly __DSH_BROWSER_PANE__?: BrowserPaneBridgeLike } {
  if (!isBridgeHost(value)) throw new TypeError("[panel] 宿主不是对象");
  return value;
}
/**
 * 判据：值能不能当面板桥用（本包真正调的那几格：`open` / `bounds` / `navigate` / `close` / `state` / `subscribe`）。
 * @param value - `__DSH_BROWSER_PANE__` 上读到的值。
 * @returns 能不能当桥用。
 */
function isBrowserPaneBridge(value: unknown): value is BrowserPaneBridgeLike {
  return ["open", "bounds", "navigate", "close", "state", "subscribe"].every(
    (name) => typeof propertyOf(value, name) === "function",
  );
}
/**
 * 拿桥（非桌面宿主里没有它：面板在这种宿主里不渲染）。
 * @param host - 默认当前 window（测试可注入）。
 * @returns 桥，或 `undefined`。
 */
export function browserPaneOf(
  host: { readonly __DSH_BROWSER_PANE__?: BrowserPaneBridgeLike } = bridgeHostOf(globalThis),
): BrowserPaneBridgeLike | undefined {
  const found = propertyOf(host, "__DSH_BROWSER_PANE__");
  return isBrowserPaneBridge(found) ? found : undefined;
}

/**
 * 把 DOM 矩形换算成面板矩形（整数像素；壳照这个摆 view）。
 *
 * **语义**：取的是元素的 **border box**（`getBoundingClientRect()`），四舍五入到整数像素。
 * 调用方必须保证该元素是**裸盒**（无 padding / border）——否则 border box 比网页应占的内容区大，
 * 原生 view 会盖住相邻的地址栏或溢出面板。这条约束住在 `panel.view.tsx` 的落点盒子注释里。
 *
 * 不换算 DIP/CSS 比：Electron 的 `WebContentsView.setBounds` 与页面 CSS px 都是 DIP，页面无缩放时 1:1。
 * @param element - 面板的落点元素（`null` 表示还没挂上）。
 * @returns 面板矩形，或 `undefined`（元素不在就什么都不报）。
 */
export function panelBoundsOf(
  element: { getBoundingClientRect(): PaneBox } | null,
): PaneRect | undefined {
  if (element === null) return undefined;
  const rect = element.getBoundingClientRect();
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
  };
}