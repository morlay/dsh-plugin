// 浏览器半用例的两处「宿主面替身」：下载（`URL.createObjectURL` + `<a download>`）与元素读取。
//
// 为什么集中在这里：这两件事在多个 dom 用例里各抄了一遍，而它们的**装法**有讲究——
// 装一个 happy-dom 没有的 `URL` 成员要用 `Object.defineProperty`（赋值），不是把 `URL` 断言成手写的形状；
// 读一个元素要判 `instanceof`（`as HTMLElement` 只是把「取错了元素」这件事藏到后面那句 `fireEvent`）。
import { vi } from "vitest";

/** 记下来的下载：blob 字节与文件名（按发生顺序）。 */
export interface CapturedDownloads {
  readonly blobs: Blob[];
  readonly filenames: string[];
}

/**
 * 装一份浏览器下载面并开始记录（happy-dom 没有对象 URL）。
 * @returns 记录用的两个数组（用例自己读）。
 */
export function captureDownloads(): CapturedDownloads {
  const blobs: Blob[] = [];
  const filenames: string[] = [];
  // happy-dom 缺这两个成员：装上它们（`defineProperty` 是赋值，不是断言）。
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: (blob: Blob) => {
      blobs.push(blob);
      return "blob:mock-" + String(blobs.length);
    },
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: () => {},
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    filenames.push(this.download);
  });
  return { blobs, filenames };
}

/**
 * 读一个**元素**（判 `instanceof`，取错东西当场抛，不把错误推给下一句）。
 * @param scope - 查找范围（通常是 `render(...).container`）。
 * @param selector - CSS 选择器。
 * @returns 命中的元素。
 * @throws 没有命中，或命中的不是元素。
 */
export function elementOf(scope: { querySelector(selector: string): Element | null }, selector: string): HTMLElement {
  const found = scope.querySelector(selector);
  if (!(found instanceof HTMLElement)) {
    throw new TypeError(`[spec] "${selector}" 没有命中元素`);
  }
  return found;
}
