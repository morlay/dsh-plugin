// `localStorage` / `sessionStorage` 的代理：同步内存真源 + **可替换的落盘后端**（当前是 IndexedDB）。
//
// **为什么要留这一层**：原生 `localStorage` 按 origin 隔离。桌面壳里页面可能换端口（dev server 重启、
// 多窗口不同 origin），同一个会话的偏好就读不到——它记着，另一个 origin 看不见。代理之后后端可换：
// 将来换成走主进程 IPC（`__DSH_STORAGE__` 之类），就实现**跨端口 / 跨窗口接管**。
// 那个后端的消费方是**桌面壳**（`zephyr-desktop-shell`）—— 它现在还没接，别按「跨端口已经能用」推理。
//
// **现在还没做到跨端口**：后端是 IndexedDB，它**同样按 origin 隔离**。这一层当前买到的只有
// 「接口稳定 + 同步语义」（`setItem` 之后立刻 `getItem` 读得到）；跨端口要等后端换成主进程。
// 换的那天还要补接口：现在这六个成员是 DOM `Storage` 面，**没有「跨 origin 的身份」**（比如
// 「我属于哪个 app 实例」），主进程因此分不清两份数据该不该共享。先不补（等桌面那条线真做），但记在这里。
//
// **不承诺「不会丢」**：IDB 与 localStorage 一样会被「清除站点数据」清掉。
//
// 性能不是理由：开了 `persist` 的那几个 store（插件注册表、浏览器 tab、轨迹偏好、右栏布局）state 都极小、
// 只在用户操作时变，原生 `localStorage` 的同步写是微秒级、远不到 5MB。
//
// **同步语义的底线**：内存 `Map` 是唯一真源，`setItem` 之后立刻 `getItem` 必须读得到；落盘是之后异步发生的，
// 失败只报错、不回滚内存值（回滚会让「刚写进去的值消失」比丢盘更难查）。
//
// **未实现的语义**：原生的 `storage` 事件（跨标签页通知）不触发——本装配是单标签页；
// 若将来要多标签页一致性，用 `BroadcastChannel` 广播，别指望这里。
import {
  STORAGE_DB_NAME,
  STORAGE_DB_VERSION,
  STORAGE_STORE_LOCAL,
  STORAGE_STORE_SESSION,
} from "./storage-shim.constants.ts";

/** 六个成员的同步面（**不是** DOM `Storage` 实例，所以 `instanceof Storage` 为 `false`）。 */
export interface StorageShim {
  readonly length: number;

  key(index: number): string | null;

  getItem(key: string): string | null;

  setItem(key: string, value: string): void;

  removeItem(key: string): void;

  clear(): void;
}

/** 两个 store 的名字（`local` / `session` 语义，与常量同源）。 */
export type StorageStore = typeof STORAGE_STORE_LOCAL | typeof STORAGE_STORE_SESSION;

/**
 * 落盘后端：**可替换**的那一半。
 *
 * 为什么要有它：`localStorage` 按 origin 隔离，桌面壳里换端口就读不到同一份数据；把后端抽象出来，
 * 将来换成「走主进程 IPC」就能跨端口 / 跨窗口接管（消费方是 `zephyr-desktop-shell`，它现在还没接）。
 * 缺省后端是 IndexedDB（`idbStorageBackend()`），它**同样按 origin 隔离**——即当前还没做到跨端口。
 *
 * 契约要点：`read` 在安装时全量读一次做预载；`write` **同步返回**（`setItem` 是同步 API），落盘异步发生，
 * 失败只报错、不回滚内存真源。
 */
export interface StorageBackend {
  /**
   * 全量读一个 store（安装时预载内存真源）。
   * @param store - store 名。
   * @returns 键值表；读不到就是空表。
   */
  read(store: StorageStore): Promise<Map<string, string>>;
  /**
   * 写一条（`null` 表示删除）。同步返回，落盘由后端自己排队。
   * @param store - store 名。
   * @param key - 键。
   * @param value - 值；`null` 为删除。
   */
  write(store: StorageStore, key: string, value: string | null): void;
}

/**
 * 安装结果：失败时调用方按「回落原生」处理，并把原因写进日志。
 *
 * `dispose` 把两个 `window` 属性**还原**成安装前的样子（原描述符还在就还原，否则删掉自己定义的那个）。
 * 没有它时第二次安装会直接覆盖第一次：`window.localStorage` 是全局单例，先装的 app 之后的读写会落到后装的那份
 * 内存表上——两个 app 于是共享状态。
 */
export type StorageShimResult =
  | { readonly installed: true; readonly migrated: number; readonly dispose: () => void }
  | { readonly installed: false; readonly reason: string };

/** 打开两个 store 的库（版本与 store 名在 constants 里，两处不重复写）。 */
function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(STORAGE_DB_NAME, STORAGE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of [STORAGE_STORE_LOCAL, STORAGE_STORE_SESSION]) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
      }
    };
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error ?? new Error("indexedDB 打开失败")));
  });
}

export type PendingWrite = { readonly key: string; readonly value: string | null };

/** 把一条写操作排到队列里，串行执行（同一 key 的先后顺序必须保持）。 */
function createWriter(db: IDBDatabase, store: string): (write: PendingWrite) => void {
  let tail: Promise<void> = Promise.resolve();
  return (write) => {
    tail = tail.then(
      () =>
        new Promise<void>((resolve) => {
          const tx = db.transaction(store, "readwrite");
          const target = tx.objectStore(store);
          if (write.value === null) target.delete(write.key);
          else target.put(write.value, write.key);
          tx.addEventListener("complete", () => resolve());
          tx.addEventListener("abort", () => {
            console.error(`[storage-shim] ${store} 写盘失败：`, tx.error);
            resolve();
          });
        }),
    );
  };
}

/** 读出 store 里的全部键值。 */
function readAll(db: IDBDatabase, store: string): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const target = tx.objectStore(store);
    const keys = target.getAllKeys();
    const values = target.getAll();
    tx.oncomplete = () => {
      const out = new Map<string, string>();
      keys.result.forEach((key, index) => {
        const value = values.result[index];
        if (typeof key === "string" && typeof value === "string") out.set(key, value);
      });
      resolve(out);
    };
    tx.addEventListener("error", () => reject(tx.error ?? new Error("indexedDB 读取失败")));
  });
}

/**
 * 缺省后端：IndexedDB（两个 store，写操作按 store 串行排队）。
 *
 * **它也按 origin 隔离**，所以这一层现在买到的只有「接口稳定 + 同步语义」；跨端口要等后端换成主进程 IPC。
 * @param factory - IDB 工厂；缺省取 `globalThis.indexedDB`（不可用时返回 `undefined`，由安装方走兜底）。
 * @returns 后端；环境没有 `indexedDB` 时 `undefined`。
 */
export function idbStorageBackend(
  factory: IDBFactory | undefined = globalThis.indexedDB,
): StorageBackend | undefined {
  if (factory === undefined) return undefined;
  let opened: Promise<IDBDatabase> | undefined;
  const db = (): Promise<IDBDatabase> => (opened ??= openDatabase(factory));
  const writers = new Map<StorageStore, (write: PendingWrite) => void>();
  const writerOf = async (store: StorageStore): Promise<(write: PendingWrite) => void> => {
    const existing = writers.get(store);
    if (existing !== undefined) return existing;
    const created = createWriter(await db(), store);
    writers.set(store, created);
    return created;
  };
  return {
    async read(store) {
      return await readAll(await db(), store);
    },
    write(store, key, value) {
      // 同步返回：调用方是 `setItem`（`StorageShim` 的同步面），落盘在队列里排队。
      void writerOf(store)
        .then((write) => {
          write({ key, value });
          return undefined;
        })
        .catch((error: unknown) => {
          console.error(`[storage-shim] ${store} 写盘失败：`, error);
        });
    },
  };
}

/** 用给定初值造一个同步 shim；每次写都异步刷到 `writer`。 */
export function createShim(
  initial: Map<string, string>,
  writer: (write: PendingWrite) => void,
): StorageShim {
  const map = new Map(initial);
  return {
    get length(): number {
      return map.size;
    },
    key: (index: number): string | null => [...map.keys()][index] ?? null,
    getItem: (key: string): string | null => (map.has(key) ? (map.get(key) ?? null) : null),
    setItem: (key: string, value: string): void => {
      const text = value;
      map.set(key, text);
      writer({ key, value: text });
    },
    removeItem: (key: string): void => {
      map.delete(key);
      writer({ key, value: null });
    },
    clear: (): void => {
      for (const key of Array.from(map.keys())) writer({ key, value: null });
      map.clear();
    },
  };
}

/** 把原生 storage 里的键搬进内存表（迁移一次；失败时抛，由调用方决定是否清原生）。 */
export function drainNative(native: Storage): Map<string, string> {
  const out = new Map<string, string>();
  for (let index = 0; index < native.length; index += 1) {
    const key = native.key(index);
    if (key === null) continue;
    const value = native.getItem(key);
    if (value !== null) out.set(key, value);
  }
  return out;
}

/**
 * 把某个 `window` 属性还原成安装前的样子。
 *
 * 原生属性在原型上时 `own` 是 `undefined`，删掉自己定义的那个它就重新可见。
 * @param name - 属性名。
 * @param own - 安装前的自有描述符（`undefined` 表示当时没有自有属性）。
 */
function restoreShim(
  name: "localStorage" | "sessionStorage",
  own: PropertyDescriptor | undefined,
): void {
  if (own === undefined) Reflect.deleteProperty(window, name);
  else Object.defineProperty(window, name, own);
}

/** 装一个属性的 shim 并自检（有些浏览器对 `localStorage` 的 defineProperty 会静默失败）。 */
function defineShim(
  name: "localStorage" | "sessionStorage",
  shim: StorageShim,
  native: Storage,
): void {
  Object.defineProperty(window, name, { value: shim, configurable: true, writable: false });
  const installed: unknown = name === "localStorage" ? window.localStorage : window.sessionStorage;
  if (installed === (native as unknown))
    throw new Error(`[storage-shim] ${name} 没装上：defineProperty 被忽略`);
}

/**
 * 装一份**纯内存**的 storage shim（不落盘），返回还原函数。
 *
 * 给两类调用方，都是「环境缺 `indexedDB`」这一件事的两种说法：
 * ① **测试**（happy-dom 没有 `indexedDB`）：`installStorageShim()` 在那里立刻返回
 *    `{ installed: false, reason: "indexedDB 不可用" }`，于是 `localStorage` 是 happy-dom 的原生实现——
 *    它**跨用例共享**，右栏布局之类的持久化会跨装配泄漏（症状：第二次装配读到上一次的 `layout` / `minted`）。
 *    产品里 `bootstrapClient` 先装 shim，测试也该如此：**装不上不是「不需要」，是测试环境缺 API**。
 * ② 没有 `indexedDB` 的宿主（非浏览器 / 受限环境）：同一份内存实现即可。
 *
 * 每次调用一份**独立**内存表；还原用 `Object.defineProperty` 的原描述符（原生在原型上就删掉自有属性）。
 * @returns 还原函数（用例 / app 卸载时调）。
 */
export function installMemoryStorage(): () => void {
  const ownLocal = Object.getOwnPropertyDescriptor(window, "localStorage");
  const ownSession = Object.getOwnPropertyDescriptor(window, "sessionStorage");
  const discard = (): void => {};
  defineShim("localStorage", createShim(new Map(), discard), window.localStorage);
  defineShim("sessionStorage", createShim(new Map(), discard), window.sessionStorage);
  return () => {
    restoreShim("localStorage", ownLocal);
    restoreShim("sessionStorage", ownSession);
  };
}

/**
 * 安装两个 storage 的代理（**必须在 `bootstrapClient` 之前 await**）。
 *
 * 步骤：从后端预载 → 把原生里的现有键迁进来（迁完全量写后端，成功后清空原生）→ defineProperty + 自检。
 *
 * **后端可注入**（缺省 IndexedDB，见 `idbStorageBackend()`）：桌面壳可以传一个走主进程 IPC 的后端，
 * 从而跨端口 / 跨窗口共享——那半边还没实现（见文件头）。返回值带 `dispose`，把两个 `window` 属性还原成
 * 安装前的样子；生命周期归调用方（产品是 `bootstrapClient` 的 `app.dispose` 链尾）。
 * @param backend - 落盘后端；缺省 `idbStorageBackend()`（环境没有 `indexedDB` 时走 `installed: false`）。
 * @returns 安装结果；`installed: false` 时调用方应保留原生 storage 并记一条 warn。
 */
export async function installStorageShim(
  backend: StorageBackend | undefined = idbStorageBackend(),
): Promise<StorageShimResult> {
  if (backend === undefined) return { installed: false, reason: "indexedDB 不可用" };
  const nativeLocal = window.localStorage;
  const nativeSession = window.sessionStorage;
  // 安装前的自有描述符：`dispose` 靠它还原（没有时删掉自己定义的那个）。
  const ownLocal = Object.getOwnPropertyDescriptor(window, "localStorage");
  const ownSession = Object.getOwnPropertyDescriptor(window, "sessionStorage");
  try {
    const local = await backend.read(STORAGE_STORE_LOCAL);
    const session = await backend.read(STORAGE_STORE_SESSION);
    const localShim = createShim(local, (write) => {
      backend.write(STORAGE_STORE_LOCAL, write.key, write.value);
    });
    const sessionShim = createShim(session, (write) => {
      backend.write(STORAGE_STORE_SESSION, write.key, write.value);
    });
    // 迁移：原生里现有的键全部搬进来（先写进 shim → 异步落盘），搬完再清原生。
    const carried = drainNative(nativeLocal);
    for (const [key, value] of carried) localShim.setItem(key, value);
    const carriedSession = drainNative(nativeSession);
    for (const [key, value] of carriedSession) sessionShim.setItem(key, value);
    defineShim("localStorage", localShim, nativeLocal);
    defineShim("sessionStorage", sessionShim, nativeSession);
    // 只有两个 shim 都装上、且迁移的写操作已排队，才清原生（下次启动原生是空的）。
    nativeLocal.clear();
    nativeSession.clear();
    return {
      installed: true,
      migrated: carried.size + carriedSession.size,
      dispose: () => {
        restoreShim("localStorage", ownLocal);
        restoreShim("sessionStorage", ownSession);
      },
    };
  } catch (error) {
    return { installed: false, reason: error instanceof Error ? error.message : String(error) };
  }
}