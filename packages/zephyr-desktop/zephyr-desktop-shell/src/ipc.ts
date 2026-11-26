// 主进程与 preload 共用的通道名（放独立文件：preload 顶层有 contextBridge 调用，main 不能引它）。
export const DESKTOP_IPC = {
  /** 渲染进程请求一个原生目录选择框；返回绝对路径或 `null`。 */
  directoryPick: "dsh-desktop:directory-pick",
  /** 快捷键配置的读写（渲染进程 → 主进程）。 */
  shortcutsGet: "dsh-desktop:shortcuts-get",
  shortcutsEdit: "dsh-desktop:shortcuts-edit",
  shortcutsRecording: "dsh-desktop:shortcuts-recording",
  /** 配置快照变化（主进程 → 渲染进程）。 */
  shortcutsChanged: "dsh-desktop:shortcuts-changed",
  /** 命中的原生按键手势（主进程 → 渲染进程）。 */
  shortcutsInput: "dsh-desktop:shortcuts-input",
  /** 按当前配置关窗（渲染进程 → 主进程）。 */
  shortcutsCloseWindow: "dsh-desktop:shortcuts-close-window",
  /** 内嵌浏览器面板（渲染进程 → 主进程）：开 / 摆位置 / 导航 / 关 / 读状态。 */
  browserOpen: "dsh-desktop:browser-open",
  browserBounds: "dsh-desktop:browser-bounds",
  browserNavigate: "dsh-desktop:browser-navigate",
  browserClose: "dsh-desktop:browser-close",
  browserState: "dsh-desktop:browser-state",
  /** 面板状态（主进程 → 渲染进程）：url / title / canGoBack / loading 只有这一条来源。 */
  browserChanged: "dsh-desktop:browser-changed",
  /** 存储代理的全量读 / 单条写（渲染进程 → 主进程）：真源在主进程，见 `storage.ts`。 */
  storageRead: "dsh-desktop:storage-read",
  storageWrite: "dsh-desktop:storage-write",
} as const;

/**
 * 两个 store 的名字（`local` / `session` 语义）。
 *
 * 住在通道名旁边：它是**过桥的词汇**，主进程、preload 桥与页面侧后端三处都按这一份认。
 * 与 `@morlay/zephyr-app` 的 `StorageStore` 同形——那边是消费方（壳不进浏览器框架的模块图），
 * 两边一旦漂了，装配处的赋值检查会红。
 */
export type StorageStore = "local" | "session";
