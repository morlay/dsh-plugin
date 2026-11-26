// 存储的 **preload 桥**：把页面侧的读 / 写转成 IPC，**不带任何决策**。
//
// 为什么这里一条判据都不放：键按 `appId` 分桶、write 立刻改内存、落盘去抖、失败不回滚，全在主进程
// （`storage.ts`）。桥只要「照发、照收」——将来主进程那份实现换了，桥不用动。
import { DESKTOP_IPC, type StorageStore } from "./ipc.ts";

/** 桥需要的 ipcRenderer 面（窄到只够转发：假件也好写）。 */
export interface StorageIpcLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}

/** 暴露成 `window.__DSH_STORAGE__` 的那张面。 */
export interface StorageBridge {
  /**
   * 全量读一个 store。
   * @param store - store 名。
   * @returns 键值表（普通对象过桥：与落盘文件同一形状）。
   */
  read(store: StorageStore): Promise<Record<string, string>>;
  /**
   * 写一条（`null` 为删除）。主进程收到就改内存、落盘去抖，所以**调用方不必等它**。
   * @param store - store 名。
   * @param key - 键。
   * @param value - 值；`null` 为删除。
   */
  write(store: StorageStore, key: string, value: string | null): Promise<void>;
}

/**
 * 造桥。
 * @param ipc - `ipcRenderer`（只用 `invoke`）。
 * @returns 只转发的桥。
 */
export function storageBridgeOf(ipc: StorageIpcLike): StorageBridge {
  return {
    read: async (store) => stringEntriesOf(await ipc.invoke(DESKTOP_IPC.storageRead, store)),
    write: async (store, key, value) => {
      await ipc.invoke(DESKTOP_IPC.storageWrite, store, key, value);
    },
  };
}

/**
 * 过桥的东西不可信：不是字符串表就当空（读不到 = 空表，与 `StorageBackend.read` 的契约一致）。
 * @param value - `invoke` 的返回。
 * @returns 键值表。
 */
function stringEntriesOf(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null) return {};
  // `Object.fromEntries` 走 CreateDataProperty（键是外部输入：`__proto__` 之类不会改原型）。
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => typeof entry === "string"),
  );
}
