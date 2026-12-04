// 面板矩形上报的**代码层**判据（不需要真机）：
//
// 原生 view 不跟随 CSS，它只认主进程给的 rect——所以 rect 的语义必须钉住：
//   1. 落点盒子（`[data-role="browser-pane"]`）是**裸盒**：无 padding / border。
//      `panelBoundsOf` 取的是 border box，加了内边距就等于放大网页区域，原生 view 会盖住地址栏。
//   2. `panelBoundsOf` 把 rect 取整到整数像素、宽高不为负（主进程按整数摆 view）。
//   3. 元素不在（`null`）就不上报任何东西。
//
// 与上游 `ui-sidebar-browser` 的差异是**设计性**的：上游的网页画在自己的 DOM 里，尺寸由 CSS 自动
// 跟随，它一行尺寸计算都没有（`getBoundingClientRect` / `ResizeObserver` 全无）；我们是主进程的原生
// view，只能显式上报，约束就落在这三条上。
import { render } from "@testing-library/react";
import { describe, expect, test } from "@morlay/zephyr-desktop-panel/testing";
import { panelBoundsOf, type BrowserPaneBridgeLike, type PaneBox } from "../panel-bridge.ts";
import { DesktopPanelBody } from "../panel.view.tsx";

/**
 * 判据：值能当 `Element` 用（DOM 查询的结果是 `Element | null`）。
 * @param value - 候选值。
 * @returns 能不能当元素用。
 * @throws 它不是元素。
 */
function elementOf(value: unknown): Element {
  if (!(value instanceof Element)) throw new TypeError("[spec] 不是 DOM 元素");
  return value;
}

/**
 * 一次量出来的盒子（`panelBoundsOf` 只读这四个数：给它结构化替身即可）。
 * @param value - `{ x, y, width, height }`。
 * @returns 同一个值。
 */
function rectOf(value: PaneBox): PaneBox {
  return value;
}


// happy-dom 没有 ResizeObserver：面板只用它来收「矩形变了」。
// happy-dom 没有 ResizeObserver：面板只用它来收「矩形变了」，给个空实现（按名字装，不转换类型）。
if (globalThis.ResizeObserver === undefined) {
  Reflect.set(
    globalThis,
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
}

/** 最小桥：本判据只关心盒子几何，调用一律空实现。 */
const BRIDGE: BrowserPaneBridgeLike = {
  open: async () => undefined,
  bounds: async () => undefined,
  navigate: async () => ({ ok: true }),
  close: async () => undefined,
  state: async () => undefined,
  subscribe: () => () => {},
};

describe("面板矩形的语义", () => {
  test("落点盒子是裸盒：无 padding / border（border box 就是网页该占的区域）", () => {
    const { container } = render(<DesktopPanelBody bridge={BRIDGE} />);
    const host = container.querySelector('[data-role="browser-pane"]');
    expect(host, "落点盒子不在：正文结构变了（rect 上报全靠它）").not.toBeNull();
    const style = getComputedStyle(elementOf(host));
    // happy-dom 对「没写过」的框属性给空串（浏览器给 `0px`）：两种都算零。
    const isZero = (value: string): boolean => value === "" || value === "0px" || value === "0";
    expect(
      isZero(style.paddingTop),
      "落点盒子有上内边距：rect 会比网页该占的区域大，原生 view 盖住地址栏",
    ).toBe(true);
    expect(isZero(style.paddingLeft), "落点盒子有左内边距：rect 会比网页该占的区域大").toBe(true);
    expect(isZero(style.paddingBottom), "落点盒子有下内边距：rect 会比网页该占的区域大").toBe(true);
    expect(isZero(style.borderTopWidth), "落点盒子有上边框：rect 比内容区大").toBe(true);
    // 没写 `box-sizing` 就是 `content-box`（happy-dom 与浏览器在这里的默认表示不同，一并认）。
    expect(
      ["", "content-box"],
      "落点盒子的 box-sizing 变了：border box 与内容区的换算不再等价",
    ).toContain(style.boxSizing);
  });

  test("取整到整数像素、宽高不为负", () => {
    const rect = (input: PaneBox): PaneBox => rectOf(input);
    expect(
      panelBoundsOf({
        getBoundingClientRect: () => rect({ x: 10.4, y: 20.6, width: 100.5, height: 200.4 }),
      }),
    ).toEqual({
      x: 10,
      y: 21,
      width: 101,
      height: 200,
    });
    // 折叠时宽高可能算出负数：上报 0，不把负数交给主进程。
    expect(
      panelBoundsOf({ getBoundingClientRect: () => rect({ x: 0, y: 0, width: -3, height: -4 }) }),
    ).toEqual({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
  });

  test("元素不在：什么都不上报", () => {
    expect(panelBoundsOf(null)).toBeUndefined();
  });
});