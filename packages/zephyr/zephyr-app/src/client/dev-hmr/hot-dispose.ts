// 开发期 HMR 的「换掉本模块前先收尾」接线：`import.meta.hot.dispose(...)`。
//
// 为什么归框架：一行的 `onDispose` 只在该行**被卸载**时跑；模块被 HMR 替换时没人卸载它，
// 于是它在跨行共享注册表里留下的登记还在，新模块的 `onInit` 再注册一次就撞 `already registered`。
// 收尾挂在装配入口上（`bootstrapClient`），行自己不需要知道有没有 HMR。

/** `import.meta.hot` 里我们用到的那一个成员（vite 的开发期 HMR 上下文）。 */
export interface HotContext {
  /** 本模块被替换**之前**跑的回调（vite 的 `hot.dispose`）。 */
  dispose(callback: () => void): void;
}

/**
 * 把「模块被替换前先收尾」挂到 HMR 上；没有 HMR（生产态、测试）什么都不做。
 *
 * 回调里**等**收尾的 Promise 会拖住模块替换，所以只发起不等待（`void`）：收尾是幂等的（`app.dispose`
 * 先拆 React 树再卸服务），晚一拍完成不会和下一份装配抢注册表。
 * @param hot - `import.meta.hot`（可能没有）。
 * @param dispose - 收尾函数（装配入口传 `app.dispose`）。
 * @returns 是否挂上了（没有 HMR 时为 `false`，调用方可据此决定要不要提示）。
 */
export function attachHotDispose(
  hot: HotContext | undefined,
  dispose: () => void | Promise<void>,
): boolean {
  if (hot === undefined) return false;
  hot.dispose(() => {
    void dispose();
  });
  return true;
}
