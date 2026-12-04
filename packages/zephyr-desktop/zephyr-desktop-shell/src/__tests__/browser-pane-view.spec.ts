import { describe, expect, test } from "@morlay/zephyr/testing";
import type { PaneRect } from "../browser-pane.ts";
import { isObjectLike, propertyOf } from "../shape.ts";
import {
  BROWSER_PANE_PARTITION,
  type BrowserPaneWebPreferences,
  panePermissionCheckHandlerOf,
  panePermissionRequestHandlerOf,
  webContentsPaneViewOf,
  type BrowserPaneElectronLike,
} from "../browser-pane-view.ts";

/**
 * 判据：值能不能当假 view 用（本 spec 的替身自带 `record` 与 `listeners`）。
 * @param value - 候选值。
 * @returns 能不能当 `FakeView` 用。
 */
function isFakeView(value: unknown): value is FakeView {
  return isObjectLike(value) && propertyOf(value, "record") !== undefined;
}

/**
 * 把 `View` 实例登记进假件的清单（运行期它就是 `FakeView`：同一个 `class View`）。
 * @param value - 刚构造出来的实例。
 * @returns 同一个实例。
 * @throws 它不是本 spec 的 view 替身。
 */
function fakeViewOf(value: unknown): FakeView {
  if (!isFakeView(value)) throw new TypeError("[spec] View 实例不是 FakeView");
  return value;
}

/**
 * 取事件监听（`handlers` 里存的是 `unknown`）。
 * @param value - 存下来的处理器。
 * @returns 调用口。
 * @throws 它不是一个函数。
 */
function handlerOf(value: unknown): (...args: readonly unknown[]) => void {
  if (typeof value !== "function") throw new TypeError("[spec] 事件处理器不是函数");
  return (...args: readonly unknown[]): void => {
    Reflect.apply(value, undefined, args);
  };
}

/**
 * 判据：值能不能当 `WebContentsView` 的构造面（`new` 出假 view 的那个类）。
 * @param value - 候选值。
 * @returns 是不是构造面。
 */
function isViewConstructor(
  value: unknown,
): value is new (options: { readonly webPreferences: BrowserPaneWebPreferences }) => FakeView {
  return typeof value === "function";
}

/**
 * 把假 view 的类交给 `BrowserPaneElectronLike["WebContentsView"]`（那个面要 Electron 的构造签名）。
 * @param value - 假 view 的类。
 * @returns 那个面。
 * @throws 它不是构造面。
 */
function viewConstructorOf(
  value: unknown,
): BrowserPaneElectronLike["WebContentsView"] {
  if (!isViewConstructor(value)) throw new TypeError("[spec] WebContentsView 不是构造面");
  return value;
}

const RECT: PaneRect = { x: 10, y: 20, width: 400, height: 300 };

/** 假 view：记下被调了什么，不碰真 Electron（真件由真机验）。 */
interface FakeView {
  /** 假 webContents（真 Electron 上的同名面）。 */
  readonly webContents: BrowserPaneElectronLike extends { readonly WebContentsView: new (...args: never[]) => infer V } ? V extends { readonly webContents: infer W } ? W : never : never;
  /** 摆位置（`BrowserPaneViewLike` 的成员）。 */
  setBounds(bounds: PaneRect): void;
  readonly webPreferences: Record<string, unknown>;
  readonly record: { url: string; bounds: PaneRect; closed: boolean };
  title: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  windowOpen?: (details: { readonly url: string }) => { readonly action: string };
  /** 每个事件挂的监听（真 Electron 允许一条事件挂多个监听，这里也照做）。 */
  readonly listeners: Map<string, Array<(...args: unknown[]) => void>>;
  /** 触发一次事件（把参数原样递给所有监听）。 */
  readonly emit: (event: string, ...args: unknown[]) => void;
}

/** 假 electron：只记调用。 */
function fakeElectron(): BrowserPaneElectronLike & {
  readonly views: FakeView[];
  readonly handlers: { request?: unknown; check?: unknown; download?: unknown };
  readonly partitions: string[];
} {
  const views: FakeView[] = [];
  const handlers: { request?: unknown; check?: unknown; download?: unknown } = {};
  const partitions: string[] = [];
  class View {
    readonly webPreferences: Record<string, unknown>;
    readonly record = { url: "", bounds: RECT, closed: false };
    readonly listeners = new Map<string, ((...args: never[]) => void)[]>();
    title = "";
    loading = false;
    back = false;
    forward = false;
    windowOpen?: (details: { readonly url: string }) => { readonly action: string };
    readonly webContents = {
      loadURL: async (url: string): Promise<void> => {
        this.record.url = url;
      },
      close: (): void => {
        this.record.closed = true;
      },
      isDestroyed: (): boolean => this.record.closed,
      getURL: (): string => this.record.url,
      getTitle: (): string => this.title,
      canGoBack: (): boolean => this.back,
      canGoForward: (): boolean => this.forward,
      isLoading: (): boolean => this.loading,
      on: (event: string, listener: (...args: unknown[]) => void): void => {
        const list = this.listeners.get(event) ?? [];
        list.push(listener);
        this.listeners.set(event, list);
      },
      setWindowOpenHandler: (
        handler: (details: { readonly url: string }) => { readonly action: string },
      ): void => {
        this.windowOpen = handler;
      },
    };

    constructor(options: { readonly webPreferences: Record<string, unknown> }) {
      this.webPreferences = options.webPreferences;
      views.push(fakeViewOf(this));
    }

    setBounds(bounds: PaneRect): void {
      this.record.bounds = bounds;
    }

    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(event) ?? []) Reflect.apply(listener, undefined, args);
    }
  }
  return {
    views,
    handlers,
    partitions,
    WebContentsView: viewConstructorOf(View),
    session: {
      fromPartition: (partition: string) => {
        partitions.push(partition);
        return {
          setPermissionRequestHandler: (handler: unknown) => {
            handlers.request = handler;
          },
          setPermissionCheckHandler: (handler: unknown) => {
            handlers.check = handler;
          },
          on: (event: string, listener: (...args: never[]) => void) => {
            if (event === "will-download") handlers.download = listener;
          },
        };
      },
    },
  };
}

describe("面板 view 的权限面", () => {
  test("独立分区 + 沙箱 + 无 preload + 无 node 集成", async () => {
    const electron = fakeElectron();
    const port = webContentsPaneViewOf({
      electron,
      host: { add: () => undefined, remove: () => undefined },
    });
    await port.open({ id: "browser", url: "https://example.com/", bounds: RECT });
    const options = electron.views[0]?.webPreferences ?? {};
    expect(BROWSER_PANE_PARTITION.startsWith("persist:")).toBe(true);
    expect(options.partition).toBe(BROWSER_PANE_PARTITION);
    expect(options.sandbox).toBe(true);
    expect(options.contextIsolation).toBe(true);
    expect(options.nodeIntegration).toBe(false);
    // **没有 preload**：面板里的页面拿不到壳的任何桥。
    expect("preload" in options).toBe(false);
  });

  test("权限请求一律拒、权限检查一律假、下载一律取消", () => {
    const granted: boolean[] = [];
    panePermissionRequestHandlerOf()(undefined, "media", (value) => granted.push(value));
    panePermissionRequestHandlerOf()(undefined, "notifications", (value) => granted.push(value));
    expect(granted).toEqual([false, false]);
    expect(panePermissionCheckHandlerOf()(undefined, "media", "https://example.com")).toBe(false);
    expect(panePermissionCheckHandlerOf()(undefined, "clipboard-read", "https://example.com")).toBe(
      false,
    );
    expect(panePermissionRequestHandlerOf().length).toBe(3);
    void granted;
  });
});

describe("面板的 session 钩子", () => {
  test("权限钩子与下载钩子装在面板**自己的分区**上（不是主窗口那个）", () => {
    const electron = fakeElectron();
    webContentsPaneViewOf({ electron, host: { add: () => undefined, remove: () => undefined } });
    expect(electron.partitions).toEqual([BROWSER_PANE_PARTITION]);
    expect(electron.handlers.request).toBeDefined();
    expect(electron.handlers.check).toBeDefined();
    expect(electron.handlers.download).toBeDefined();
  });

  test("下载一律取消（will-download → preventDefault），落不了盘", () => {
    const electron = fakeElectron();
    webContentsPaneViewOf({ electron, host: { add: () => undefined, remove: () => undefined } });
    const prevented: boolean[] = [];
    const handler = handlerOf(electron.handlers.download);
    handler({ preventDefault: () => prevented.push(true) });
    expect(prevented).toEqual([true]);
  });
});

describe("面板适配器（假 electron）", () => {
  test("open 建 view 并加载；重复 open 不叠实例；setBounds / navigate 落到同一个 view", async () => {
    const electron = fakeElectron();
    const added: unknown[] = [];
    const port = webContentsPaneViewOf({
      electron,
      host: { add: (view) => added.push(view), remove: () => undefined },
    });
    await port.open({ id: "browser", url: "https://example.com/", bounds: RECT });
    await port.open({ id: "browser", url: "https://example.org/", bounds: RECT });
    expect(electron.views).toHaveLength(1);
    expect(added).toHaveLength(1);
    expect(electron.views[0]?.record.url).toBe("https://example.com/");
    expect(electron.views[0]?.record.bounds).toEqual(RECT);
    port.setBounds("browser", { ...RECT, width: 500 });
    expect(electron.views[0]?.record.bounds.width).toBe(500);
    await port.navigate("browser", "https://example.net/");
    expect(electron.views[0]?.record.url).toBe("https://example.net/");
    expect(port.state("browser")?.url).toBe("https://example.net/");
  });

  test("页面要开新窗口一律拒（外链仍归系统浏览器）", async () => {
    const electron = fakeElectron();
    const port = webContentsPaneViewOf({
      electron,
      host: { add: () => undefined, remove: () => undefined },
    });
    await port.open({ id: "browser", url: "https://example.com/", bounds: RECT });
    expect(electron.views[0]?.windowOpen?.({ url: "https://example.org/" })).toEqual({
      action: "deny",
    });
  });

  test("状态变化只从主进程推（onChange），五条事件都接上", async () => {
    const electron = fakeElectron();
    const changed: string[] = [];
    const port = webContentsPaneViewOf({
      electron,
      host: { add: () => undefined, remove: () => undefined },
      onChange: (id) => changed.push(id),
    });
    await port.open({ id: "browser", url: "https://example.com/", bounds: RECT });
    const listeners = electron.views[0]?.listeners;
    expect([...(listeners?.keys() ?? [])].sort()).toEqual([
      "did-fail-load",
      "did-navigate",
      "did-start-loading",
      "did-stop-loading",
      "page-title-updated",
    ]);
    electron.views[0]?.emit("did-navigate");
    electron.views[0]?.emit("page-title-updated");
    expect(changed).toEqual(["browser", "browser"]);
  });

  test("状态带前进位与加载失败：只有主框架、且不是我们自己的打断才算失败", async () => {
    const electron = fakeElectron();
    const port = webContentsPaneViewOf({
      electron,
      host: { add: () => undefined, remove: () => undefined },
    });
    await port.open({ id: "browser", url: "https://example.com/", bounds: RECT });
    const view = electron.views[0];
    if (view === undefined) throw new Error("假 electron 没建出 view");
    view.forward = true;
    expect(port.state("browser")?.canGoForward).toBe(true);
    expect(port.state("browser")?.error).toBeUndefined();

    // (event, errorCode, errorDescription, validatedURL, isMainFrame)
    view.emit("did-fail-load", undefined, -105, "ERR_NAME_NOT_RESOLVED", "https://x.test/", true);
    expect(port.state("browser")?.error).toEqual({
      code: -105,
      description: "ERR_NAME_NOT_RESOLVED",
    });

    // 子框架失败不算：面板画的是主文档。
    view.emit("did-start-loading");
    view.emit("did-fail-load", undefined, -105, "ERR_NAME_NOT_RESOLVED", "https://x.test/", false);
    expect(port.state("browser")?.error).toBeUndefined();

    // ERR_ABORTED（-3）不算：那是我们自己换地址把这次加载打断的。
    view.emit("did-fail-load", undefined, -3, "ERR_ABORTED", "https://x.test/", true);
    expect(port.state("browser")?.error).toBeUndefined();

    // 导航开始/成功都清掉上一轮的失败。
    view.emit("did-fail-load", undefined, -105, "ERR_NAME_NOT_RESOLVED", "https://x.test/", true);
    view.emit("did-navigate");
    expect(port.state("browser")?.error).toBeUndefined();
  });
  test("页面要开新窗口：http(s) 交系统浏览器，然后仍拒；非法协议不外抛", async () => {
    const electron = fakeElectron();
    const opened: string[] = [];
    const port = webContentsPaneViewOf({
      electron,
      host: { add: () => undefined, remove: () => undefined },
      openExternal: (url) => opened.push(url),
    });
    await port.open({ id: "browser", url: "https://example.com/", bounds: RECT });
    const handler = electron.views[0]?.windowOpen;
    expect(handler?.({ url: "https://example.org/a" })).toEqual({ action: "deny" });
    expect(handler?.({ url: "javascript:alert(1)" })).toEqual({ action: "deny" });
    expect(opened).toEqual(["https://example.org/a"]);
  });

  test("close 销毁 view 并从窗口摘掉；关一个没开的不报错", async () => {
    const electron = fakeElectron();
    const removed: unknown[] = [];
    const port = webContentsPaneViewOf({
      electron,
      host: { add: () => undefined, remove: (view) => removed.push(view) },
    });
    await port.close("nope");
    await port.open({ id: "browser", url: "https://example.com/", bounds: RECT });
    await port.close("browser");
    expect(electron.views[0]?.record.closed).toBe(true);
    expect(removed).toHaveLength(1);
    expect(port.opened).toEqual([]);
    expect(port.state("browser")).toBeUndefined();
  });
});