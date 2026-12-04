// 桌面壳的**主进程存储**（桥）：页面侧 `localStorage` / `sessionStorage` 代理的落盘后端。
//
// **为什么真源在主进程**：页面的 `localStorage` 按 **origin** 隔离。桌面壳里页面可能换端口（dev server
// 重启、多窗口不同 origin），同一份偏好就读不到——它记着，另一个 origin 看不见。数据搬到主进程、按
// `appId`（配置里的 `desktop.id`，打包用的那个）分桶之后，键里**不含 origin**，所以从哪个端口进页面
// 读到的都是同一份。
//
// **判据边界**：本文件只证主进程这一侧自洽（同 appId 往返 / 不同 appId 隔离 / write 同步返回 / 落盘后
// 新实例能预载）。跨端口本身要两个真 origin（真机才验得出）——但**④ 通过就满足了它的数据前提**：
// 数据不按 origin 分、重启能读回来，剩下的只是装配（第 4 步：桌面入口把 `desktopStorageBackend()` 递给
// `installStorageShim`）。
//
// **同步语义与 `attachPersistence` 同契约**：内存表是唯一真源，`storageWrite` 立即改内存后就返回，
// 落盘去抖合并（缺省 100ms）；**写文件失败只 `console.error`、不回滚内存**——回滚会让「刚写进去的值消失」，
// 比丢盘更难查。
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DESKTOP_IPC, type StorageStore } from "./ipc.ts";
import type { ElectronLike } from "./electron-like.ts";

/** 落盘文件的名字（在 `userData` 下，与 `shortcuts.json` / `window-state.json` 同一处）。 */
export const STORAGE_FILE = "storage.json";

/** 去抖缺省值（毫秒）：页面一次操作常连着几条 `setItem`，合并成一次写盘。 */
const DEFAULT_DEBOUNCE_MS = 100;

/** 一个 app 实例的两张表（`local` / `session` 各一张；值都是字符串，`Storage` 面只存字符串）。 */
type StoreTables = Map<StorageStore, Map<string, string>>;

/** 装存储桥需要的部署值。 */
export interface StorageHostOptions {
  /** electron 面（只用 `ipcMain`：存储不碰窗口）。 */
  readonly electron: Pick<ElectronLike, "ipcMain">;
  /** `userData`（`storage.json` 落在这里）。 */
  readonly userData: string;
  /**
   * 数据按它分桶：`desktop.id`（打包用的那个，`appId`）。
   *
   * **不能换成 windowId / origin**：换端口时 origin 变了，而同一个 app 实例的偏好必须还是那一份。
   */
  readonly appId: string;
  /** 落盘去抖（毫秒）；缺省 100。 */
  readonly debounceMs?: number;
}

/** 桥的收尾操作。 */
export interface StorageHost {
  /** 把当前全部数据立刻写盘（去抖没到期也写）；退出与测试用。 */
  flush(): Promise<void>;
  /** 清定时器并做最后一次落盘尝试。 */
  dispose(): Promise<void>;
}

/**
 * 装上存储桥：预载文件 → 注册两个 handler。
 *
 * 预载在**开窗之前**完成（页面一上来就会 `read`）：所以本函数是 async，调用方 await 它再开窗。
 * @param options - electron 面、userData、appId 与去抖。
 * @returns 收尾操作。
 */
export async function installStorage(options: StorageHostOptions): Promise<StorageHost> {
  const file = join(options.userData, STORAGE_FILE);
  /** 内存真源：appId → 两张表。 */
  const byApp = await loadBuckets(file);
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  /** 去抖定时器（存在就说明「还有没写盘的变化」）。 */
  let timer: NodeJS.Timeout | undefined;
  /** 写盘串行队列：同一份文件两次 `writeFile` 并发会互相截断。 */
  let writing: Promise<void> = Promise.resolve();

  const flush = (): Promise<void> => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    // 先拍快照：写盘期间的新变化留给下一次（它自己会再排一次 flush）。
    // 整份覆写：一个进程只有一个 `appId`（单实例锁 + userData 按 `desktop.id` 分目录），所以不会丢别人的桶。
    // 退化形态（两个 app 共用同一份 userData 并同时写）：后写的那份按自己启动时读到的快照覆盖对方的桶——
    // 这是「一份文件一个真源」的代价，要共享就把 appId 也共享。
    const snapshot = snapshotOf(byApp);
    writing = writing.then(async () => {
      try {
        await writeFile(file, `${JSON.stringify(snapshot, undefined, 2)}\n`, "utf8");
      } catch (error) {
        // 只报错、不回滚：内存仍是真源，下一次写会把这份也带上。
        console.error(`[desktop-shell] ${STORAGE_FILE} 落盘失败（内存真源保留）：`, error);
      }
      return undefined;
    });
    return writing;
  };

  const schedule = (): void => {
    // 已经在等：合并进那一次（一次开窗里几十条 setItem 只写一次盘）。
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, debounceMs);
  };

  const { ipcMain } = options.electron;
  ipcMain.handle(DESKTOP_IPC.storageRead, async (_event, store: unknown) => {
    // 过桥用**普通对象**（键值表）：结构简单、与落盘文件同一形状，也省掉「Map 过 contextBridge 行不行」的疑问。
    return Object.fromEntries(tableOf(byApp, options.appId, storeNameOf(store)));
  });
  ipcMain.handle(DESKTOP_IPC.storageWrite, async (_event, store, key, value) => {
    const table = tableOf(byApp, options.appId, storeNameOf(store));
    // 降级形态：键不是非空字符串、值既不是字符串也不是 null 时**抛**（渲染侧 `void invoke` 收到拒绝，
    // 内存不变）。宁可报错，也不静默当「删除」或写进 `[object Object]`。
    if (typeof key !== "string" || key.length === 0) throw new Error("storage: 键必须是非空字符串");
    if (value !== null && typeof value !== "string")
      throw new Error("storage: 值必须是字符串或 null（null 表示删除）");
    if (value === null) table.delete(key);
    else table.set(key, value);
    // **同步语义**：内存已改，这里就返回。渲染侧的 `setItem` 是同步 API，绝不能等落盘。
    schedule();
  });

  return { flush, dispose: () => flush() };
}

/**
 * 取（必要时建）某个 app 的某张表。
 * @param byApp - 内存真源。
 * @param appId - app 实例的身份。
 * @param store - store 名。
 * @returns 那张表（可写）。
 */
function tableOf(
  byApp: Map<string, StoreTables>,
  appId: string,
  store: StorageStore,
): Map<string, string> {
  let tables = byApp.get(appId);
  if (tables === undefined) {
    // 两张表一起建：落盘形状固定（`{ local, session }`），不随「先写哪个 store」变。
    tables = new Map([
      ["local", new Map()],
      ["session", new Map()],
    ]);
    byApp.set(appId, tables);
  }
  const table = tables.get(store);
  if (table === undefined) throw new Error(`storage: 内部表缺失：${appId}/${store}`);
  return table;
}

/**
 * 过桥的 store 名 → 联合类型。
 * @param value - 渲染进程给的任意值。
 * @returns store 名。
 * @throws Error 不是 `local` / `session`：名字错了是编程错误，不静默落到某一张表上。
 */
function storeNameOf(value: unknown): StorageStore {
  if (value === "local" || value === "session") return value;
  throw new Error(`storage: 未知的 store（只有 local / session）：${String(value)}`);
}

/**
 * 内存真源 → 落盘形状：`{ [appId]: { local: {...}, session: {...} } }`（人能读，也能手改）。
 * @param byApp - 内存真源。
 * @returns 可 `JSON.stringify` 的普通对象。
 */
function snapshotOf(
  byApp: Map<string, StoreTables>,
): Record<string, Record<string, Record<string, string>>> {
  return Object.fromEntries(
    [...byApp].map(([appId, tables]) => [
      appId,
      Object.fromEntries([...tables].map(([store, table]) => [store, Object.fromEntries(table)])),
    ]),
  );
}

/**
 * 读盘上的整份表。**文件是外部输入**：坏了一层就丢一层，全坏就当空——不因为一份坏文件让应用起不来。
 * @param file - 落盘文件的绝对路径。
 * @returns 内存真源的初值。
 */
async function loadBuckets(file: string): Promise<Map<string, StoreTables>> {
  const byApp = new Map<string, StoreTables>();
  const raw = await readFile(file, "utf8").catch(() => undefined);
  if (raw === undefined) return byApp;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.error(`[desktop-shell] ${STORAGE_FILE} 不是合法 JSON（按空处理）：`, error);
    return byApp;
  }
  if (!isRecord(parsed)) return byApp;
  for (const [appId, value] of Object.entries(parsed)) {
    if (!isRecord(value)) continue;
    byApp.set(
      appId,
      new Map([
        ["local", stringEntriesOf(value["local"])],
        ["session", stringEntriesOf(value["session"])],
      ]),
    );
  }
  return byApp;
}

/**
 * 一层键值表（非字符串的值丢掉）。
 * @param value - 盘上的那一层（不可信）。
 * @returns 键值表（`Map`：键来自外部输入，`__proto__` 之类的键在普通对象上会改原型）。
 */
function stringEntriesOf(value: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!isRecord(value)) return out;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") out.set(key, entry);
  }
  return out;
}

/**
 * @param value - 任意值。
 * @returns 是不是普通对象（数组与 `null` 不算）。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
