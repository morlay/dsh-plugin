// 测试里的 DOM 读口：`querySelector` 家族返回 `Element | null`，用例要的是具体元素类型——判据收在这里。
//
// 为什么不用 `as HTMLElement`：那是断言；`instanceof` 是**真判据**（happy-dom 下 `HTMLInputElement` 等
// 构造面都在），失败时还能直接报「找不到 / 不是那个标签」，比 `null` 上一个属性访问清楚。

/**
 * 按选择器取一个元素，并确认它是某个具体标签（`instanceof` 收窄）。
 * @param container - 查询范围（元素或 document）。
 * @param selector - CSS 选择器。
 * @param ctor - 期望的构造面（`HTMLElement` / `HTMLInputElement` / …）。
 * @returns 该元素。
 * @throws 找不到，或标签不对。
 */
export function queryOf<T extends Element>(
  container: Element | Document | null | undefined,
  selector: string,
  ctor: abstract new () => T,
): T {
  const found = container?.querySelector(selector) ?? null;
  if (!(found instanceof ctor)) throw new Error(`[spec] 找不到元素 ${selector}`);
  return found;
}

/**
 * 按选择器取一个元素；找不到就抛（返回类型是 `Element`）。
 * @param container - 查询范围。
 * @param selector - CSS 选择器。
 * @returns 该元素。
 * @throws 找不到。
 */
export function elementOf(
  container: Element | Document | null | undefined,
  selector: string,
): Element {
  const found = container?.querySelector(selector) ?? null;
  if (found === null) throw new Error(`[spec] 找不到元素 ${selector}`);
  return found;
}

/**
 * 按选择器取一个 `HTMLElement`。
 * @param container - 查询范围。
 * @param selector - CSS 选择器。
 * @returns 该元素。
 * @throws 找不到或不是 HTML 元素。
 */
export function htmlOf(
  container: Element | Document | null | undefined,
  selector: string,
): HTMLElement {
  return queryOf(container, selector, HTMLElement);
}

/**
 * 按选择器取一个 `<input>`。
 * @param container - 查询范围。
 * @param selector - CSS 选择器。
 * @returns 该 input。
 * @throws 找不到或不是 input。
 */
export function inputOf(
  container: Element | Document | null | undefined,
  selector: string,
): HTMLInputElement {
  return queryOf(container, selector, HTMLInputElement);
}

/**
 * 按选择器取一个 `<textarea>`。
 * @param container - 查询范围。
 * @param selector - CSS 选择器。
 * @returns 该 textarea。
 * @throws 找不到或不是 textarea。
 */
export function textAreaOf(
  container: Element | Document | null | undefined,
  selector: string,
): HTMLTextAreaElement {
  return queryOf(container, selector, HTMLTextAreaElement);
}

/**
 * 按选择器取一个 `HTMLElement`；**允许没有**（返回 `null`）。
 * @param container - 查询范围。
 * @param selector - CSS 选择器。
 * @returns 该元素，或 `null`。
 */
export function htmlOfMaybe(
  container: Element | Document | null | undefined,
  selector: string,
): HTMLElement | null {
  const found = container?.querySelector(selector) ?? null;
  return found instanceof HTMLElement ? found : null;
}

/**
 * 自 `scope` 向上找最近的匹配元素（`closest` 返回 `Element | null`）。
 * @param scope - 起点。
 * @param selector - CSS 选择器。
 * @returns 该元素。
 * @throws 找不到或不是 HTML 元素。
 */
export function closestOf(scope: Element | null | undefined, selector: string): HTMLElement {
  const found = scope?.closest(selector) ?? null;
  if (!(found instanceof HTMLElement)) throw new Error(`[spec] ${selector} 上没有这个祖先`);
  return found;
}
/**
 * 把一个元素当 `HTMLElement` 用（`cloneNode` 这类返回 `Node` 的地方）。
 * @param value - 候选值。
 * @returns 该元素。
 * @throws 不是 HTML 元素。
 */
export function htmlOfValue(value: unknown): HTMLElement {
  if (!(value instanceof HTMLElement)) throw new Error("[spec] 不是 HTML 元素");
  return value;
}
