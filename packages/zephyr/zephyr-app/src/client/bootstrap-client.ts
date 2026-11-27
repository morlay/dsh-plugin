// 应用 client 入口的**框架侧工厂**：入口归应用，框架只提供「怎么装、怎么挂」。
//
// 应用自己的 `app-boot` 只需要按依赖顺序给出清单：
//
//   await bootstrapClient({ providers: [
//     ...provideSettingHost(),        // 配置面：Locale / Theme 都要它
//     ...provideClientChain(),
//     ...provideTheme(),
//     ...provideLayout(),
//     ...provideSessions(),           // 业务行
//   ] })
//
// —— 启动页、`UiRenderer.mount`、卸载顺序都在这里统一；装配顺序仍由清单决定（见 `client/provide.ts`）。
import { bootstrapApplication, type App, type ProviderEntry } from "@morlay/zephyr";
import { BootPage } from "./app-boot/boot-page.ts";
import { installStorageShim } from "./storage-shim/storage-shim.service.ts";
import { UiRenderer } from "./renderer/ui-renderer.contract.ts";
import { Remote } from "@morlay/zephyr-app/contract";
import { attachHotDispose, type HotContext } from "./dev-hmr/hot-dispose.ts";

/**
 * 读 `import.meta.hot`（vite 的开发期 HMR 上下文）。
 *
 * 单独一个函数是为了让入口那一行读起来是「挂收尾」，而不是一段 `as` 断言：类型侧没有 vite 的
 * `ImportMeta` 声明（我们不引 `vite/client`），这里收窄一次。
 * @returns HMR 上下文，生产态为 `undefined`。
 */
function importMetaHot(): HotContext | undefined {
  return (import.meta as ImportMeta & { readonly hot?: HotContext }).hot;
}

/** 装配输入。 */
export interface BootstrapClientOptions {
  /** 要装的 provider 清单（框架链 + 应用自己的链）。 */
  readonly providers: readonly ProviderEntry[];
  /** 挂载点；默认 `#root`。 */
  readonly container?: HTMLElement;
  /** 装配超时（毫秒）；默认 30s。 */
  readonly timeoutMs?: number;
}

/**
 * 装配并挂载客户端应用。
 * @param options - 要装的 provider 清单与挂载点。
 * @returns 已挂载的 `App`（调用方负责在需要时 `dispose`）。
 */
export async function bootstrapClient(options: BootstrapClientOptions): Promise<App> {
  const container = options.container ?? document.getElementById("root");
  if (container === null) throw new Error("[dsh] entry: #root 挂载点不存在");

  // `localStorage` / `sessionStorage` 必须在**任何行装载之前**被代理掉：上游的持久化在 apply 期就读它们。
  // 它是**框架前提**（和「挂 `#root`」「先拆 React 树再卸服务」同一层），所以归这里而不是应用的 `app-boot`：
  // 应用不该知道有个 shim。还原（`dispose`）接在下面的 `app.dispose` 链尾——**没有它**时光是「装了不还原」，
  // HMR 重跑入口会再装一次、覆盖第一份内存表，旧表里的数据静默丢失。
  const storage = await installStorageShim();
  if (!storage.installed) {
    console.warn(`[dsh] storage 代理未安装，回落原生 storage：${storage.reason}`);
  }

  // 未捕获错误的**长期观测**：`pageerror` 只给 message，栈要靠这里打出来。
  // 组件树里异步回调抛的错不会走 `console.error`，没有这一条就只能看到一句干巴巴的消息。
  window.addEventListener("error", (event) => {
    const error = event.error as Error | undefined;
    console.error("[dsh] 未捕获错误：", error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    console.error("[dsh] 未处理的 rejection：", event.reason);
  });

  // 启动页：装配期间显示「正在加载 / 失败了」（失败原因只在 console 里，没有它就是白屏）。
  const boot = new BootPage(container);
  let app: App;
  try {
    app = await bootstrapApplication({
      providers: options.providers,
      timeoutMs: options.timeoutMs ?? 30_000,
    });
  } catch (error) {
    // 装配失败必须**可见**：启动页只显示一句话，真正的原因在 console（这是长期观测，不是临时探针）。
    console.error("[dsh] 客户端装配失败：", error);
    throw error;
  }
  try {
    boot.dispose();
  } catch (error) {
    // 启动页清理失败不该阻断挂载。
    console.warn("[dsh] boot.dispose failed", error);
  }
  // **挂载的卸载要接进 app 的生命周期**：`mount` 返回卸载函数，不接的话 `dispose()` 只拆服务、
  // React 树还活着；组件下一次渲染时 `slots` 已经空了，就抛
  // `renderSlot('root') before any 'root' registration (boot order)`（测试里表现为"未捕获异常"，
  // 真机上表现为热重载后白屏）。
  const unload = app.get(UiRenderer).mount(container);
  // **先拆 React 树，再卸服务**：`ctx.effect` 的 disposer 跑在子 fiber 之后，那时 `slots` 已经被清空，
  // React 任何一次更新都会抛 `renderSlot('root') before any 'root' registration (boot order)`
  // （测试里是"未捕获异常"，真机上热重载后白屏）。包一层 `dispose` 保证顺序。
  const dispose = app.dispose.bind(app);
  app.dispose = async (): Promise<void> => {
    unload();
    await dispose();
    // **最后还原 storage**：行还活着时还原会让它们的持久化读写落到原生表上。
    if (storage.installed) storage.dispose();
  };
  // **开发期：本模块被 HMR 替换前先按卸载路径收尾**。一行的 `onDispose` 只在它被卸载时跑，
  // 模块被替换时没人卸载它——它在跨行共享注册表里留下的登记还在，新模块 `onInit` 再注册一次就撞
  // `already registered`。挂在装配入口上，所有行一次覆盖（行自己不需要知道有没有 HMR）。
  // 生产态 `import.meta.hot` 是空的：这一行什么都不做。
  attachHotDispose(importMetaHot(), () => app.dispose());
  // 公共调试钩子（不是临时探针）：自动化与人工排查从这里取容器与已解析的服务。
  // `app.get` 要 token 类而不是名字，所以这里直接把常用的几个实例一并给出。
  try {
    (globalThis as { __dsh?: { app: App; remote: unknown } }).__dsh = {
      app,
      remote: app.get(Remote),
    };
  } catch (error) {
    // 调试钩子拿不到 `Remote` 不该让整页挂掉：记一笔，页面照常。
    console.warn("[dsh] 调试钩子没能取到 Remote：", error);
  }
  return app;
}
