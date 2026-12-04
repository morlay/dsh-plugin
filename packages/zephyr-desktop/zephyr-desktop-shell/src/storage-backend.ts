// 页面侧的**存储后端**：`localStorage` / `sessionStorage` 代理（`@morlay/zephyr-app/client` 的
// `installStorageShim`）落盘到主进程。
//
// **为什么要换后端**：页面的 `localStorage` 按 origin 隔离，桌面壳换端口（dev server 重启 / 多窗口不同
// origin）就读不到同一份偏好。走主进程之后数据按 `appId`（`desktop.id`）共享，与页面从哪个 origin 来无关。
//
// **`write` 必须同步返回**：`setItem` 是同步 API，绝不能等 IPC——主进程收到就改内存，落盘去抖。所以这里
// `void invoke(...)`（不 await）；送不到主进程只报错，不回滚页面侧的内存真源（那里已经改过了）。
//
// 本文件是**浏览器半**（`exports` 的 `./storage-backend`）：不引 node 与 electron，只读 `globalThis` 上的
// 那一个属性。返回形状与 `@morlay/zephyr-app/client` 的 `StorageBackend` 同形（结构性一致：壳不进浏览器
// 框架的模块图），一致性由装配处的赋值检查钉住。
import type { StorageStore } from "./ipc.ts";
import type { StorageBridge } from "./storage-bridge.ts";
import { callableOf, isObjectLike, propertyOf } from "./shape.ts";

/** 本文件只看宿主上的这一个属性（不引 DOM lib：壳的 tsconfig 只带 node 的类型面）。 */
export interface DesktopStorageHost {
  readonly __DSH_STORAGE__?: StorageBridge;
}

/**
 * 判据：值能当 `StorageBridge` 用（preload 暴露的桥：`read` / `write` 都在）。
 * @param value - `globalThis` 或替身宿主。
 * @returns 能不能当桥用。
 */
function isStorageBridge(value: unknown): value is StorageBridge {
  return (
    typeof callableOf(value, "read") === "function" &&
    typeof callableOf(value, "write") === "function"
  );
}

/**
 * 判据：值能不能当取桥的宿主（有 `__DSH_STORAGE__` 这一格）。
 * @param value - 候选值。
 * @returns 能不能当宿主。
 */
function isStorageHost(value: unknown): value is DesktopStorageHost {
  return isObjectLike(value) && propertyOf(value, "__DSH_STORAGE__") !== undefined;
}

/**
 * 取桥宿主（页面侧是 `globalThis`，测试里是替身）。
 * @param value - `globalThis` 或替身。
 * @returns 宿主面。
 * @throws 它没有 `__DSH_STORAGE__`。
 */
function storageHostOf(value: unknown): DesktopStorageHost {
  if (!isStorageHost(value)) {
    // `globalThis` 是**页面侧**的宿主：没有桥说明 preload 没装（`installed: false` 的那条路）。
    return {};
  }
  return value;
}
/**
 * 主进程后端（给 `installStorageShim()` 当参数）。
 * @param host - 取桥的宿主；缺省 `globalThis`（preload 把它 expose 在页面上）。
 * @returns 后端；**没有桥时 `read` 会拒**，`installStorageShim` 据此返回 `installed: false` 并回落原生。
 */
export function desktopStorageBackend(
  host: DesktopStorageHost = storageHostOf(globalThis),
): {
  read(store: StorageStore): Promise<Map<string, string>>;
  write(store: StorageStore, key: string, value: string | null): void;
} {
  const bridge = (): StorageBridge => {
    const found = propertyOf(host, "__DSH_STORAGE__");
    if (!isStorageBridge(found))
      throw new Error("[dsh] 没有 __DSH_STORAGE__：这不是桌面壳的页面");
    return found;
  };
  return {
    // 代理要的是 `Map`（`createShim` 直接拿它当真源），过桥的是普通对象：在这里装一次。
    read: async (store) => new Map(Object.entries(await bridge().read(store))),
    write: (store, key, value) => {
      // **同步返回**：落盘是之后异步发生的事；失败只报错（内存真源已经改过，不回滚）。
      void bridge()
        .write(store, key, value)
        .catch((error: unknown) => {
          console.error(`[dsh] storage 写入没送到主进程（${store}/${key}）：`, error);
        });
    },
  };
}
