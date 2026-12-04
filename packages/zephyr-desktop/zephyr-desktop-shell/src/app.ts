// Electron 主进程入口：**一张清单一个生命周期**（壳行 + 宿主行同树）。
//
// 两条硬约束：
// 1. **不能在本模块顶层 `await app.whenReady()`**：Electron 要等主进程入口模块**求值完成**才触发
//    ready，在顶层等 ready 就是死锁（症状：进程在、窗口不出、端口不监听，日志停在 "等 app ready"）。
//    所以 ready 之后的逻辑全部放进 `start()`，由 `whenReady().then(...)` 触发。
// 2. **electron 必须走静态 `import`**：Electron 的 ESM 主进程会把内置 `electron` 模块注入进来。
//    用 `createRequire(import.meta.url)("electron")` 会绕过那个补丁——在 asar 内解析到
//    `node_modules/electron`（导出可执行文件路径字符串）或干脆 `Cannot find module 'electron'`，
//    两种结果都会让 `electron.app` 不可用。
import * as electronBuiltin from "electron";
import { access, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CliModeValues, ZephyrDesktopConfig } from "@morlay/zephyr-cli";
import { shellDebugOf } from "./debug.ts";
import { deploymentLineOf } from "./deployment-line.ts";
import { devToolsOf } from "./dev-tools.ts";
import { devModeOf } from "./dev-mode.ts";
import type { ElectronLike, ElectronWindow } from "./electron-like.ts";
import { reportEvent, reportFailure } from "./failure.ts";
import { nodeInspectorOf } from "./inspector.ts";
import { applyJsFlags } from "./js-flags.ts";
import {
  browserPaneRoutesOf,
  type BrowserPaneRoutes,
  type PaneOpenInput,
  type PaneRect,
} from "./browser-pane.ts";
import {
  BROWSER_PANE_PARTITION,
  webContentsPaneViewOf,
  type BrowserPaneElectronLike,
} from "./browser-pane-view.ts";
import { DESKTOP_IPC } from "./ipc.ts";
import { senderIdOf, type InvokeEventLike } from "./ipc-owner.ts";
import {
  callableOf,
  messageOf,
  numberOf,
  propertyOf,
  stringArgOf,
  stringOf,
} from "./shape.ts";
import { menuTemplateOf } from "./menu.ts";
import { navigationPlanOf } from "./navigation.ts";
import { inheritShellEnv, loginShellEnv } from "./shell-env.ts";
import { installShortcuts } from "./shortcuts.ts";
import { focusWindowOf } from "./single-instance.ts";
import { DEFAULT_WINDOW_SIZE, windowOptionsOf } from "./window.ts";
import {
  loadWindowState,
  saveWindowState,
  windowStateOf,
  type WindowState,
} from "./window-state.ts";

const electron = electronOf(electronBuiltin);

/**
 * 判据：值是不是桌面身份（`id` 与 `name` 必备，其余可选）。
 * @param value - 候选值。
 * @returns 能不能当 `ZephyrDesktopConfig` 用。
 */
function isDesktopConfig(value: unknown): value is ZephyrDesktopConfig {
  return stringOf(value, "id") !== undefined && stringOf(value, "name") !== undefined;
}

/**
 * 取桌面身份（环境变量或 `Resources/desktop.json` 里的 JSON）。
 * @param value - `JSON.parse` 的结果。
 * @returns 身份。
 * @throws 缺 `id` / `name`。
 */
function desktopConfigOf(value: unknown): ZephyrDesktopConfig {
  if (!isDesktopConfig(value)) throw new TypeError("[shell] desktop 配置缺 id / name");
  return value;
}
/**
 * 判据：值能当 Electron 主进程模块用（本包读的几面都在）。
 *
 * `electron` 在打包形态由宿主 `require` 拿到、在 dev 形态由 `electronBuiltin` 给：两边都是
 * 那个模块对象，静态上没有类型（壳不依赖 electron 的类型包）。
 * @param value - 候选值。
 * @returns 能不能当 `ElectronLike` 用。
 */
function isElectronLike(value: unknown): value is ElectronLike {
  return ["app", "BrowserWindow", "ipcMain", "nativeTheme"].every(
    (name) => propertyOf(value, name) !== undefined,
  );
}

/**
 * 取 Electron 主进程模块面。
 * @param value - `electronBuiltin`（`require("electron")` 的结果）。
 * @returns 模块面。
 * @throws 它不是 electron 模块。
 */
function electronOf(value: unknown): ElectronLike {
  if (!isElectronLike(value)) throw new TypeError("[shell] require(\"electron\") 不是主进程模块");
  return value;
}

/**
 * 判据：值能当面板视图侧的 electron 面用（`WebContentsView` 与 `session` 在）。
 * @param value - 主进程模块面。
 * @returns 能不能当 `BrowserPaneElectronLike` 用。
 */
function isBrowserPaneElectronLike(value: unknown): value is BrowserPaneElectronLike {
  return propertyOf(value, "WebContentsView") !== undefined && propertyOf(value, "session") !== undefined;
}

/**
 * 取面板视图侧需要的 electron 面。
 * @param value - 主进程模块面。
 * @returns 那个面。
 * @throws 它没有 `WebContentsView` / `session`。
 */
function browserPaneElectronOf(value: unknown): BrowserPaneElectronLike {
  if (!isBrowserPaneElectronLike(value))
    throw new TypeError("[shell] electron 缺 WebContentsView / session（面板视图装不起来）");
  return value;
}

/**
 * 判据：值是不是一个矩形（四格数字）。
 * @param value - 候选值。
 * @returns 能不能当 `PaneRect` 用。
 */
function isPaneRect(value: unknown): value is PaneRect {
  return ["x", "y", "width", "height"].every((key) => numberOf(value, key) !== undefined);
}

/**
 * 取一个矩形（IPC 入参）。
 * @param value - IPC 参数。
 * @returns 矩形。
 * @throws 四格不齐。
 */
function paneRectOf(value: unknown): PaneRect {
  if (!isPaneRect(value)) throw new TypeError("[shell] setBounds 的矩形缺数字字段");
  return value;
}

/**
 * 判据：值是不是 `open` 的入参（`id` 与 `bounds` 必填，`url` 可选）。
 * @param value - 候选值。
 * @returns 能不能当 `PaneOpenInput` 用。
 */
function isPaneOpenInput(value: unknown): value is PaneOpenInput {
  if (stringOf(value, "id") === undefined) return false;
  const url = propertyOf(value, "url");
  if (url !== undefined && typeof url !== "string") return false;
  return isPaneRect(propertyOf(value, "bounds"));
}

/**
 * 取 `open` 的入参（IPC 入参）。
 * @param value - IPC 参数。
 * @returns 入参。
 * @throws 形状不对。
 */
function paneOpenInputOf(value: unknown): PaneOpenInput {
  if (!isPaneOpenInput(value))
    throw new TypeError("[shell] browserOpen 的入参缺 id / bounds（或 url 不是字符串）");
  return value;
}

/**
 * 判据：值是不是 `will-navigate` 的事件参数（能拦就行）。
 * @param value - 候选值。
 * @returns 能不能当 `NavigationEvent` 用。
 */
function isNavigationEvent(value: unknown): value is NavigationEvent {
  return typeof callableOf(value, "preventDefault") === "function";
}

/**
 * 取 `will-navigate` 的事件参数。
 * @param value - 回调的第一个参数。
 * @returns 事件。
 * @throws 它没有 `preventDefault`。
 */
function navigationEventOf(value: unknown): NavigationEvent {
  if (!isNavigationEvent(value)) throw new TypeError("[shell] will-navigate 事件没有 preventDefault");
  return value;
}

/**
 * `console-message` 的正文：新版是 `(event, level, message, …)`，旧版把 message 放在 event 上。
 * @param args - 回调参数。
 * @returns 正文。
 */
function consoleTextOf(args: readonly unknown[]): string {
  const message = stringOf(args[2], "message") ?? stringOf(args[2], "value");
  if (message !== undefined) return message;
  const fromEvent = stringOf(args[0], "message") ?? stringOf(args[0], "value");
  return fromEvent ?? "";
}

/**
 * 宿主装配函数的返回值（`{ dispose }`）。
 * @param value - `boot(mode)` 的结果（可能是 Promise）。
 * @returns 卸载面。
 * @throws 它没有 `dispose`。
 */
async function bootAppOf(value: unknown): Promise<{ dispose(): Promise<void> }> {
  const resolved = await value;
  const dispose = callableOf(resolved, "dispose");
  if (dispose === undefined) throw new TypeError("[shell] 宿主装配函数没有返回 dispose");
  return {
    dispose: async () => {
      await dispose();
    },
  };
}
/** 一个窗口实例（类型从 `ElectronLike` 的构造面派生，壳不静态依赖 electron 的类型包）。 */
type ShellWindow = InstanceType<ElectronLike["BrowserWindow"]>;

/** `will-navigate` 的事件参数（壳只用到能不能拦）。 */
interface NavigationEvent {
  preventDefault(): void;
}

/** 形态只从环境来：`dev`（页面走 dev server）/ `packaged`（页面与宿主都在随包产物里）。 */
const dev = process.env.ZEPHYR_DESKTOP_MODE === "dev";

// 打包形态给同进程的宿主打标记：应用据此把 `dev.include` 清空（全部预构建）。
if (!dev) process.env.ZEPHYR_DESKTOP_PACKAGED = "1";

/** 调试面是开发者模式的只读投影（标记文件在 userData 下面），见下面的 `shellDebugOf(devMode)`。 */

// **目录名用应用的 id**（`ai.deepseek.zephyr.custom`），不用显示名：显示名会变，id 不变；而且显示名
// 里的空格进路径只会带来麻烦。两层：
//   ~/Library/Application Support/<id>/electron/   ← Electron 的 userData（缓存、偏好、磁盘存储）
//   ~/Library/Application Support/<id>/            ← DSH_HOME（`data/`、`cache/`）
//
// id 来自 `desktop.json`（打包）或环境变量（dev）—— 读它要在 ready 之前，所以**不能**等 ready，
// 但可以顶层 await（Electron 等的是入口模块求值完成，不是 ready）。
const desktopIdentity = await readDesktop();
// **userData 只从部署值来**：由 `zephyr-desktop-bundle` 一处算出（壳不自己拼 appData，也不读第二个变量
// 兜底——两处各算一次，早晚对不上）。
const userData = await requireUserData();
electron.app.setPath("userData", userData);
// V8 上限要在 ready 之前挂：读历史时的高堆水位会直接变成活动监视器里的 footprint（理由见 `js-flags.ts`）。
applyJsFlags(electron.app.commandLine);

// 开发者模式：环境变量 / `--zephyr-debug` / userData 下的 `debug` 标记文件（任一条成立就开）。
// 三源合并与持久化都在 `dev-mode.ts`——菜单是它唯一的运行期写口；打包形态从 Finder 启动既没有环境
// 变量也没有参数，所以后两条是它的入口。`ShellDebug` 只是它的只读投影：菜单里一开，日志立刻就吵。
const devMode = await devModeOf({ userData, env: process.env, argv: process.argv });
const debug = shellDebugOf(devMode);

// 开发面动作：`DevMode` 与 `InspectorPort` 的接线——关模式收 Inspector、退出收 Inspector、打不开标灰。
// 状态一变就重画菜单（不重开窗口）。
const devTools = devToolsOf({
  devMode,
  inspector: nodeInspectorOf(),
  report: reportEvent,
  onChange: () => {
    installMenu();
  },
});

// 受限环境（容器 / 无 GPU / 无沙箱权限）里 Electron 的 GPU 与沙箱进程会 FATAL 退出。
// 这两个开关必须在 ready 之前设；由 `desktop dev` 通过环境变量显式打开，打包形态不受影响。
if (process.env.ZEPHYR_DESKTOP_NO_SANDBOX === "1") {
  electron.app.commandLine.appendSwitch("no-sandbox");
  electron.app.disableHardwareAcceleration();
}

/** 上次关窗时的状态（读文件不需要 ready；夹进工作区要等 ready —— `screen` 模块在 ready 前不可用）。 */
const savedWindowState = await loadWindowState(userData);

/** 这次启动要用的窗口状态（`start()` 里算：夹回可见区域要问当前显示器）。 */
let windowState: WindowState | undefined;

/** 当前窗口（目录选择器与单实例聚焦都挂在它上面）。 */
let primaryWindow: ShellWindow | undefined;

/** 进行中的选择：同一窗口重复点击复用同一个对话框，不叠开。 */
let pendingPick: Promise<string | null> | undefined;

/** 内嵌浏览器面板的收尾（关窗 / 退出时把 view 都关掉，不残留 webContents）。 */
let closeBrowserPanes: (() => Promise<void>) | undefined;

/** 宿主树（打包形态才有；关窗后要连它一起收）。 */
let hostApp: { dispose(): Promise<void> } | undefined;

/** 快捷键桥的收尾（退出时释放持久化）。 */
let shortcuts: { dispose(): void } | undefined;

/** 退出只走一次（`window-all-closed` 与错误路径都到这里）。 */
let quitting = false;

// 单实例：**拿不到锁就退出**，第二份宿主会抢同一个数据根（`shortcuts.json`、宿主库）。
// 锁按 userData 认：同一个工作区的两次 `desktop dev` 撞锁，不同工作区互不影响。
if (!electron.app.requestSingleInstanceLock()) {
  await reportEvent("已有实例：聚焦现有窗口后退出");
  electron.app.quit();
} else {
  electron.app.on("second-instance", () => {
    void reportEvent("第二个实例：聚焦现有窗口", focusWindowOf(primaryWindow));
  });
  // ready 之后的全部工作：不阻塞模块求值。
  electron.app
    .whenReady()
    .then(start)
    .catch(async (error: unknown) => {
      // 打包形态看不见 stderr：这条也必须落文件，否则「双击没反应」。
      await reportFailure("启动", error);
      electron.app.quit();
    });
}

/**
 * 起壳：装 TS 运行时（dev）→ 菜单与桥 → 装配壳 + 宿主 → 开窗口。
 * @returns 装配完成后无返回（生命周期跟着窗口与 app 走）。
 */
async function start(): Promise<void> {
  // 先整份继承登录 shell 的环境（GUI 启动的 PATH 只有系统默认值，rc 里 export 的键也读不到）：
  // 壳里派生出去的终端 / git / pnpm 与各 provider 的 key 都依赖它。**不打印键名**：
  // 登录 shell 里还有一堆凭证，日志只记变化了几项。
  const inherited = inheritShellEnv(process.env, await loginShellEnv());
  debug.log(`已继承登录 shell 环境：${String(inherited.length)} 项`);
  installDirectoryPicker();
  // 快捷键桥：页面侧的 `provideShortcuts()` 依赖它（缺了那一行构造失败）。
  shortcuts = installShortcuts({
    electron,
    userData,
    getWindow: () => primaryWindow,
  });
  // 窗口状态要问当前显示器（`screen` 只能在 ready 之后用）。
  windowState = windowStateOf(
    savedWindowState,
    electron.screen.getPrimaryDisplay().workArea,
    initialSize(),
  );
  installMenu();
  // 打包形态看不见 stderr：开发者模式是开是关决定菜单里有什么，必须落文件。
  await reportEvent("开发者模式", devMode.enabled ? "开" : "关");
  // **唯一的退出路径**：最后一个窗口关掉 → 收桥 → 收宿主树 → 退出。
  electron.app.on("window-all-closed", () => void quit());
  await reportEvent("start：环境与桥就绪");
  const desktop = desktopIdentity;
  // dev 形态：窗口只是一个浏览器，页面与资源全走工作区的 dev server（vite）。
  // 这条路上不装 TS loader、不装配宿主——宿主在 `zephyr dev` 那个进程里，壳不该跑两份。
  if (dev) {
    await reportDeployment();
    await openWindow(desktop, process.env.ZEPHYR_DESKTOP_URL ?? "http://127.0.0.1:3080/");
    return;
  }
  // **工作目录对齐**：CLI 起子进程时 cwd = 应用工作区；壳启动时把它设成闭包目录（`Resources/runtime`，
  // 真目录）。两者都让"装配根 = cwd"，应用与各条链不需要为形态分叉。
  const runtimeDir = join(resourcesPath(), "runtime");
  process.chdir(runtimeDir);
  await reportEvent("start：工作目录", runtimeDir);
  await reportEvent("start：装配宿主（与 dev 同一套）");

  // **宿主自带装配**：产物里的 `bootstrap.mjs` 就是它（`zephyr build` 生成，`(mode) => App`）。
  // 壳不再自己 `bootstrapApplication`——那会让「装配根、部署值、productionProviders 的叠法」在
  // 壳与产物里各写一份；两份一旦漂移，症状是打包形态起来之后指回构建机的源码树。
  // 它的 `src/server.ts` 是**源码面**（TS），所以先装闭包里的 loader 再加载它。
  await installLoader(runtimeDir);
  const mode = await reportDeployment();
  await reportEvent("start：装配宿主清单");
  hostApp = await bootHost(runtimeDir, mode);

  // **与 desktop dev 一模一样的跑法**：宿主自己起 vite，页面从 http 进。唯一的差别是装配面
  // （`Resources/runtime` 而不是工作区）与数据根（用户数据目录而不是工作区）。
  // 地址优先用宿主回写的实际值：期望端口被占时 `WebServer` 会顺延，写死 3080 就会打开一个空端口。
  const url = process.env.ZEPHYR_SERVER_URL ?? `http://127.0.0.1:${process.env.PORT ?? "3080"}/`;
  await reportEvent("start：等宿主就绪", url);
  await openWindow(desktop, url);
}

/**
 * 收尾：释放快捷键持久化、收宿主树，再退出。
 * @returns 收完即退出。
 */
async function quit(): Promise<void> {
  if (quitting) return;
  quitting = true;
  // 先收调试端口与面板：进程退出后 `lsof` 里不该还剩这条监听 / 这条连接。
  await devTools.dispose();
  await closeBrowserPanes?.();
  shortcuts?.dispose();
  await hostApp?.dispose().catch(async (error: unknown) => reportFailure("收起宿主", error));
  electron.app.quit();
}

/**
 * 装产品菜单（裁剪默认菜单：开发者模式关着时没有 Reload / DevTools / Inspector）。
 *
 * 每次状态变化都重建一次：菜单是开发者模式与 Inspector 的**唯一**显示面，重建比改单项安全。
 */
function installMenu(): void {
  const template = menuTemplateOf({
    platform: process.platform,
    appName: desktopIdentity?.name ?? electron.app.getName(),
    debug: devTools.enabled,
    inspector: devTools.inspector,
    on: {
      toggleDevMode: () => void devTools.toggleDevMode(),
      toggleInspector: () => void devTools.toggleInspector(),
      copyInspectorAddress: () => {
        copyInspectorAddress();
      },
    },
  });
  electron.Menu.setApplicationMenu(electron.Menu.buildFromTemplate(template));
}

/**
 * 把 Inspector 地址放进剪贴板（菜单项只在有地址时可点，这里再挡一次：没有就不动剪贴板）。
 */
function copyInspectorAddress(): void {
  const address = devTools.inspector.address;
  if (address === undefined) return;
  electron.clipboard.writeText(address);
  void reportEvent("已复制主进程 Inspector 地址", address);
}

/**
 * 第一次启动的窗口尺寸（配置里的 `desktop.window`，缺项回落到缺省）。
 * @returns 宽高。
 */
function initialSize(): { readonly width: number; readonly height: number } {
  const window = desktopIdentity?.window;
  return {
    width: window?.width ?? DEFAULT_WINDOW_SIZE.width,
    height: window?.height ?? DEFAULT_WINDOW_SIZE.height,
  };
}

/**
 * 装内嵌浏览器面板：主进程建 view（`WebContentsView` + 独立分区），渲染进程只发五个意图。
 *
 * 判据全在 {@link browserPaneRoutesOf} 里（协议白名单、pane 在不在、重复 open 不叠），这里只做准入：
 * **只有本窗口的 renderer 能发**（与目录选择器同一条判据）。
 * @param window - 本窗口（view 挂在它的 `contentView` 上）。
 */
function installBrowserPane(window: ShellWindow): void {
  const port = webContentsPaneViewOf({
    electron: browserPaneElectronOf(electron),
    host: {
      add: (view) => {
        window.contentView.addChildView(view);
      },
      remove: (view) => {
        window.contentView.removeChildView(view);
      },
    },
    // 状态只有这一条来源：主进程推，渲染侧不自推。
    onChange: (id) => {
      window.webContents.send(DESKTOP_IPC.browserChanged, { id, state: routes.state(id) });
    },
    // 面板里 `target=_blank` / 跨站链接：交系统浏览器（与主窗口同一处置），面板自身不弹第二块。
    openExternal: (url) => {
      void electron.shell.openExternal(url).catch(async (error: unknown) => {
        await reportFailure("打开外部链接", error);
      });
    },
  });
  const routes: BrowserPaneRoutes = browserPaneRoutesOf({
    port,
    partition: BROWSER_PANE_PARTITION,
  });
  closeBrowserPanes = async (): Promise<void> => {
    await Promise.all(port.opened.map((id) => routes.close(id)));
  };
  // 发起方读的是 `event.sender.id`（`IpcMainInvokeEvent` 没有 `senderId`，见 `ipc-owner.ts`）。
  const owned = (event: InvokeEventLike): boolean => {
    const senderId = senderIdOf(event);
    return senderId !== undefined && window.owns(senderId);
  };
  electron.ipcMain.handle(DESKTOP_IPC.browserOpen, async (event, ...args: unknown[]) =>
    owned(event)
      ? routes.open(paneOpenInputOf(args[0]))
      : { ok: false, reason: "不是本窗口的请求" },
  );
  electron.ipcMain.handle(DESKTOP_IPC.browserBounds, async (event, ...args: unknown[]) =>
    owned(event)
      ? routes.setBounds(stringArgOf(args, 0, "setBounds"), paneRectOf(args[1]))
      : false,
  );
  electron.ipcMain.handle(DESKTOP_IPC.browserNavigate, async (event, ...args: unknown[]) =>
    owned(event)
      ? routes.navigate(
          stringArgOf(args, 0, "navigate"),
          stringArgOf(args, 1, "navigate"),
        )
      : { ok: false, reason: "不是本窗口的请求" },
  );
  electron.ipcMain.handle(DESKTOP_IPC.browserClose, async (event, ...args: unknown[]) => {
    if (!owned(event)) return;
    await routes.close(stringArgOf(args, 0, "close"));
  });
  electron.ipcMain.handle(DESKTOP_IPC.browserState, async (event, ...args: unknown[]) =>
    owned(event) ? routes.state(stringArgOf(args, 0, "state")) : undefined,
  );
}

/**
 * 原生目录选择器：渲染进程通过 preload 的 `__DSH_DIRECTORY_PICKER__.pick()` 请求。
 *
 * 三条判据与参考实现一致：只认**拥有窗口**的 renderer、同一窗口的选择去重、窗口最小化时先恢复再弹。
 */
function installDirectoryPicker(): void {
  electron.ipcMain.handle(DESKTOP_IPC.directoryPick, async (event) => {
    const window = primaryWindow;
    if (window === undefined || window.isDestroyed()) return null;
    // 不认野 renderer：只有我们自己那个窗口能弹原生对话框（发起方在 `event.sender` 上）。
    const senderId = senderIdOf(event);
    if (senderId !== undefined && !window.owns(senderId)) return null;
    if (pendingPick !== undefined) return pendingPick;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    pendingPick = electron.dialog
      .showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] })
      .then((result) => (result.canceled ? null : (result.filePaths[0] ?? null)))
      .finally(() => {
        pendingPick = undefined;
      });
    return pendingPick;
  });
}

/**
 * preload 的产物名：与 `main.mjs` 并排躺在 `dist/` 里。
 *
 * **它必须是包的一个出口**（`package.json` 的 `"./preload"`）：`devkit build` 只从 `exports` 推导入口
 * （`devpackages/devkit/src/build/compile.ts` 的 `planOf`），没进出口的源文件不会被构建，而缺了它窗口
 * 照开（见 `openWindow`）。
 */
const PRELOAD_FILE = "preload.mjs";

/**
 * 文件在不在。
 * @param path - 绝对路径。
 * @returns 在不在。
 */
async function existsOf(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/**
 * 开窗口并加载一个地址。
 * @param desktop - 配置里的 `desktop` 段（第一次启动的窗口尺寸）。
 * @param url - 页面地址（它的源就是「本源」，其余跳转按 `navigation.ts` 的判据处理）。
 * @returns 加载完成（失败只记录，不退出：窗口还在，能看错误页）。
 */
async function openWindow(desktop: ZephyrDesktopConfig | undefined, url: string): Promise<void> {
  const preload = join(import.meta.dirname, PRELOAD_FILE);
  // **产物不齐就不开窗**：缺 preload 时 Electron 只在渲染进程控制台说一句
  // "Unable to load preload script"，窗口照常显示——壳的桥（`__DSH_BROWSER_PANE__` / `dshDesktop` /
  // `__DSH_STORAGE__` / `__DSH_DIRECTORY_PICKER__`）与 `<html data-platform>` 却全都不在，
  // 症状是"桌面能用，但桌面能力全没了"（浏览器面板不注册、macOS 拖不动窗口、darwin 样式不生效）。
  // 装配错误要在启动那一步就说出来，不能留给界面上的空白。
  if (!(await existsOf(preload))) {
    const error = new Error(
      `没有 preload 产物：${preload}（构建入口漏了 \`./preload\` 出口？见 ${PRELOAD_FILE} 的注释）`,
    );
    await reportFailure("加载 preload", error);
    throw error;
  }
  const created = new electron.BrowserWindow(
    windowOptionsOf(desktop, process.platform, {
      preload,
      ...(windowState === undefined ? {} : { state: windowState }),
    }),
  );
  // 目录选择器只认这一个窗口：把 webContents id 绑上去，后续请求按它准入。
  const window: ShellWindow = Object.assign(created, {
    owns: (senderId: number) => created.webContents.id === senderId,
  });
  primaryWindow = window;
  // 关窗时存状态（**只存用户拖动出来的那份**：最大化之前的矩形，下次才能回到原处）。
  window.on("close", () => {
    void saveWindowState(userData, {
      bounds: window.getNormalBounds(),
      maximized: window.isMaximized(),
    });
  });
  installNavigationGuards(window, new URL(url).origin);
  installBrowserPane(window);
  // preload **在**但没跑起来（语法 / 顶层 await / 依赖解析）：与「文件不存在」同样致命，
  // 而现场同样只有渲染进程控制台那一句——这条落文件（`reportFailure` 不受开发者模式开关影响）。
  window.webContents.on("preload-error", (...args: never[]) => {
    const path = stringArgOf(args, 0, "preload-error");
    const error = args[1];
    void reportFailure("执行 preload", new Error(`${path}: ${messageOf(error)}`));
  });
  // 渲染进程的 console：白屏的唯一现场（模块 404 / 语法错 / CSP 都只在这里说）。
  // **同时落 `shell-entry.log`**：打包形态的 stderr 没人看得到，而白屏正是「双击没反应」的那一类。
  if (debug.enabled) {
    window.webContents.on("console-message", (...args: never[]) => {
      const text = consoleTextOf(args);
      debug.renderer(text);
      void reportEvent("renderer", text);
    });
  }
  if (windowState?.maximized === true) window.maximize();
  window.once("ready-to-show", () => window.show());
  // **不自动开 DevTools**：它是独立窗口，只有排查白屏时才需要；开着开发者模式就把所有窗口都拖上一个
  // DevTools，正常使用时只是噪音。菜单里已有 `toggleDevTools`（视图菜单，开发者模式开着才出现），随时能开。
  try {
    await reportEvent("窗口：加载页面", url);
    await window.loadURL(url);
    await reportEvent("窗口：加载完成", url);
    debug.log(`已加载 ${url}`);
  } catch (error) {
    // 打包形态收不到 stderr：这条必须落文件（否则表现就是「窗口没出来、进程自己退了」）。
    await reportFailure("加载页面", error);
  }
}

/**
 * 装导航判据：**本源放行，外链交系统浏览器，其余拒**。
 * @param window - 窗口。
 * @param origin - 页面自己的源。
 */
function installNavigationGuards(window: ElectronWindow, origin: string): void {
  const openExternal = (target: string): void => {
    // 外部浏览器打不开不该拖住页面：记一笔就完（错误永远落文件）。
    void electron.shell.openExternal(target).catch(async (error: unknown) => {
      await reportFailure("打开外部链接", error);
    });
  };
  // 页面要开新窗口：桌面形态只有一扇窗，一律拒；http(s) 改成交给系统浏览器。
  window.webContents.setWindowOpenHandler((details) => {
    const plan = navigationPlanOf(details.url, origin);
    if (plan.kind === "external") openExternal(plan.url);
    return { action: "deny" };
  });
  // 窗口内的导航（点链接、`location.assign`）：本源放行（vite 自己的换页与 reload 都在这条上）。
  window.webContents.on("will-navigate", (...args: never[]) => {
    const event = navigationEventOf(args[0]);
    const plan = navigationPlanOf(stringArgOf(args, 1, "will-navigate"), origin);
    if (plan.kind === "allow") return;
    event.preventDefault();
    if (plan.kind === "external") openExternal(plan.url);
  });
}

/**
 * `Resources` 的根：打包形态是 `process.resourcesPath`；**不用打整包**就能验打包分支时，用
 * `ZEPHYR_DESKTOP_RESOURCES_ROOT` 指到 `.zephyr`（那里并列着 `dist/`、`runtime/`）。
 * @returns 绝对路径（未打包且没给覆盖时是空串）。
 */
function resourcesPath(): string {
  const fromEnv = process.env.ZEPHYR_DESKTOP_RESOURCES_ROOT;
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  return stringOf(process, "resourcesPath") ?? "";
}

/**
 * 报一次壳侧的部署路径（**把 mode 交给应用之前**）：三形态（`desktop dev` / 打包后的 app /
 * `zephyr dev`）各自的装配根与缓存根不同，同名包因此可能解析到不同版本。这一行与 CLI 侧的
 * `[cli-mode]` 同字段，并排放就能对比；这里只说本层算出的值，不改解析。
 *
 * 两条都是**既有的**通道：stderr（终端里与 CLI 的行并排）与事件日志（打包形态没有 stderr，只剩文件）。
 * @returns 交给应用的部署值（与打出来的是同一个对象）。
 */
async function reportDeployment(): Promise<CliModeValues> {
  const mode = shellMode();
  const line = deploymentLineOf({
    form: dev ? "dev" : "packaged",
    mode,
    userData: currentUserData(),
    packaged: isPackaged(),
  });
  process.stderr.write(`${line}\n`);
  await reportEvent(line);
  return mode;
}

/**
 * 同进程的宿主看到的 `ZEPHYR_DESKTOP_PACKAGED` 是否为 `1`（打包形态在模块求值时打上）。
 * @returns 是否打包形态。
 */
function isPackaged(): boolean {
  return process.env.ZEPHYR_DESKTOP_PACKAGED === "1";
}

/**
 * Electron 此刻认的 `userData`（启动行要打它：与部署值递进来的那个可能不同）。
 * @returns 绝对路径；`app.getPath` 拿不到就是 `undefined`（启动行里写 `?`）。
 */
function currentUserData(): string | undefined {
  try {
    return electron.app.getPath("userData");
  } catch {
    return undefined;
  }
}

/**
 * 读部署值里的 userData（Electron 的 profile：页面存储、窗口状态、快捷键、粘住的页面端口）。
 *
 * 缺了就是装配错误：这个值只有 `zephyr-desktop-bundle` 一处能算（见目录契约），壳不自己拼。
 * @returns 绝对路径。
 * @throws 报告后退出——没有 profile 的窗口会写到 Electron 的缺省目录，等于换一个浏览器。
 */
async function requireUserData(): Promise<string> {
  const fromEnv = process.env.ZEPHYR_DESKTOP_USER_DATA;
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  const error = new Error(
    "没有 ZEPHYR_DESKTOP_USER_DATA：桌面形态的 userData 由 zephyr-desktop-bundle 算出后显式给（壳不自己拼 appData）。",
  );
  await reportFailure("启动", error);
  electron.app.quit();
  throw error;
}

/**
 * 读部署值里的数据根（DSH_HOME）。
 * @returns 绝对路径。
 * @throws 缺值时抛（壳不再造 `<工作区>/workspace` 那样的缺省）。
 */
function requireDataDir(): string {
  const fromEnv = process.env.ZEPHYR_DESKTOP_DATA_DIR;
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  throw new Error(
    "没有 ZEPHYR_DESKTOP_DATA_DIR：数据根由 zephyr-desktop-bundle 递（壳不造缺省）。",
  );
}

/**
 * 装闭包里的 TS 运行时入口：宿主的源码面入口（`src/server.ts`）要靠它加载。
 *
 * 从 **`runtime` 的清单**解析而不是壳自己：闭包里就带着这个 loader（`zephyr build` 装进去的），
 * 壳那份是 asar 内的另一份——同进程里两套模块实例会各自注册 hooks。
 * @param runtimeDir - 闭包根（`Resources/runtime`）。
 * @throws Error 闭包里没有 loader（产物不齐）。
 */
async function installLoader(runtimeDir: string): Promise<void> {
  const requireFromRuntime = createRequire(join(runtimeDir, "package.json"));
  const loader = requireFromRuntime.resolve("@morlay/dsh-oxc-node");
  await import(pathToFileURL(loader).href);
}

/**
 * 产物里的装配入口：`bootstrap.mjs` 的默认导出就是 `(mode) => App`（`zephyr build` 生成）。
 * @param runtimeDir - 闭包根（`Resources/runtime`）。
 * @param mode - 壳侧的部署值（本函数不改它，原样交给入口）。
 * @returns 已装配的宿主树（`dispose` 收整棵树）。
 */
async function bootHost(
  runtimeDir: string,
  mode: CliModeValues,
): Promise<{ dispose(): Promise<void> }> {
  // 宿主入口在 **asar 之外**的 `Resources/runtime`（闭包根，与壳的工作目录同一处）。
  const entry = process.env.ZEPHYR_DESKTOP_HOST_ENTRY ?? join(runtimeDir, "bootstrap.mjs");
  const loaded = await import(pathToFileURL(entry).href);
  const boot = callableOf(loaded, "default");
  if (boot === undefined) {
    throw new Error(`${entry} 没有导出装配函数（应当是 zephyr build 生成的 (mode) => App）。`);
  }
  return bootAppOf(boot(mode));
}

/**
 * 壳侧的部署值：`dev` 是**形态**（壳由 `ZEPHYR_DESKTOP_MODE` 判断，应用只看这个值）。
 * @returns 与 `CliModeValues` 同形的对象。
 */
function shellMode(): CliModeValues {
  // dev：`desktop dev` 把**应用工作区与数据根**递进来（宿主读工作区的 `package.json` / `src/client`）。
  const fromEnv = process.env.ZEPHYR_DESKTOP_WORKSPACE;
  if (fromEnv !== undefined) {
    return {
      command: ["desktop", "dev"],
      workspace: fromEnv,
      profileDir: fromEnv,
      dataDir: requireDataDir(),
      // 原始写法由 CLI 递进来（`desktop dev` 知道用户写的是 `--data-dir xdg` 还是 `workspace`）；
      // 没给时退回历史缺省值，壳不自己推断。
      dataDirSpec: process.env.ZEPHYR_DESKTOP_DATA_DIR_SPEC ?? "workspace",
      // dev 形态：起始目录就是应用工作区（用户在那里跑 `desktop dev`）。
      defaultWorkingDirectory: fromEnv,
      configFile: "",
      // 形态事实由**壳**递给宿主（装配面因此不必自己读 env）：dev 形态这里是 `false`。
      packaged: false,
    };
  }
  // 打包：**装配面是 `Resources/runtime`（真目录，asar 之外）**——闭包的 `package.json`、`src/client`、
  // `node_modules`、`bootstrap.mjs` 都在那里。必须是真目录：`chdir` 要进得去，而 `chdir`
  // 进不了 asar。**数据根在用户目录**（只读位置写不进去，也不能是 `/`）。
  const workspace = join(resourcesPath(), "runtime");
  // 数据根由启动器（打包形态的第一跳）给出：`<appData>/<desktop.id>` 这一层，下面有 `electron/`
  // （Electron 的 userData）与 `cache/`（运行期缓存）。壳不在这里拼 appData。
  const dataDir = requireDataDir();
  return {
    command: ["desktop", "dev"],
    workspace,
    profileDir: workspace,
    dataDir,
    dataDirSpec: "xdg",
    // 起始目录**不能**是装配根（`Resources/runtime` 在应用包内、只读）：桌面形态从用户主目录开始，
    // 之后由界面里选的工作目录接管。
    defaultWorkingDirectory: homedir(),
    configFile: "",
    // 打包形态：壳在模块求值时打的 `ZEPHYR_DESKTOP_PACKAGED=1` 就是这一条的唯一来源。
    packaged: isPackaged(),
  };
}

/**
 * 读桌面身份：dev 由环境变量给，打包形态读 `Resources/desktop.json`。
 * @returns 配置里的 `desktop` 段，或 `undefined`。
 */
async function readDesktop(): Promise<ZephyrDesktopConfig | undefined> {
  const fromEnv = process.env.ZEPHYR_DESKTOP_DESKTOP;
  if (fromEnv !== undefined) return desktopConfigOf(JSON.parse(fromEnv));
  try {
    return desktopConfigOf(JSON.parse(await readFile(join(resourcesPath(), "desktop.json"), "utf8")));
  } catch {
    return undefined;
  }
}
