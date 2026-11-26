// 判据（**只在主进程侧测**，不碰真机）：
//
// ① 同 appId：写 → 读回来（往返，两张表互不串）
// ② 不同 appId：写 A → 读 B 是空；B 写同一键也不污染 A（**appInstance 级**的隔离）
// ③ write 同步返回：调完立刻读到新值（去抖没到期、文件都还没有 —— 内存是唯一真源）
// ④ 落盘：去抖到期文件里有值；新实例读同一文件能预载（= 跨端口的数据前提，见 `storage.ts` 文件头）
//
// 另外两条守「文件是外部输入」与「非法参数不静默」：坏文件丢掉那一层、未知 store 直接拒。
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { describe, expect, test } from "@morlay/zephyr/testing";
import type { ElectronInvokeEvent, ElectronLike } from "../electron-like.ts";
import { DESKTOP_IPC } from "../ipc.ts";
import { installStorage, STORAGE_FILE } from "../storage.ts";

/** 一个 app 实例的身份（打包用的是 `desktop.id`）。 */
const APP = "ai.deepseek.zephyr.custom";

/**
 * 假 ipcMain：只记 handler，用例自己按通道调用（真 IPC 由 Electron 递参数，这里判的不是那一层）。
 * @returns `electron.ipcMain` 面 + 按通道调用的口子。
 */
function fakeIpc(): {
  readonly ipcMain: ElectronLike["ipcMain"];
  // 属性而不是方法签名：用例要解构它（方法签名会让 `unbound-method` 报一次）。
  readonly call: (channel: string, ...args: unknown[]) => Promise<unknown>;
} {
  // 事件形状照 `IpcMainInvokeEvent`：发起方是 `sender`（`senderId` 不是字段，见 `ipc-owner.ts`）。
  const handlers = new Map<
    string,
    (event: ElectronInvokeEvent, ...args: unknown[]) => Promise<unknown>
  >();
  return {
    ipcMain: {
      handle: (channel, listener) => {
        handlers.set(channel, listener);
      },
    },
    call: async (channel, ...args) => {
      const handler = handlers.get(channel);
      if (handler === undefined) throw new Error(`没有 handler：${channel}`);
      return await handler({ sender: { id: 1 } }, ...args);
    },
  };
}

/**
 * @returns 一个空的 userData（每个用例一份，用例结束就删）。
 */
async function tempUserData(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dsh-storage-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * @param file - 绝对路径。
 * @returns 文件在不在。
 */
async function fileExists(file: string): Promise<boolean> {
  return await stat(file).then(
    () => true,
    () => false,
  );
}

/**
 * 等到条件成立（去抖是定时器：只看一次会随机器快慢飘）。
 * @param condition - 判据。
 * @param budgetMs - 等多久就判失败。
 */
async function waitFor(condition: () => Promise<boolean>, budgetMs: number): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  if (!(await condition())) throw new Error(`等超时（${String(budgetMs)}ms）`);
}

describe("主进程存储（按 appId 的真源）", () => {
  test("① 同 appId：写 → 读回来；两张表互不串；写 null 就是删除", async () => {
    const userData = await tempUserData();
    const { ipcMain, call } = fakeIpc();
    const host = await installStorage({ electron: { ipcMain }, userData, appId: APP });
    await call(DESKTOP_IPC.storageWrite, "local", "dsh.sidebar-right.v1.s1", "{}\n");
    await call(DESKTOP_IPC.storageWrite, "session", "tab", "b");
    expect(await call(DESKTOP_IPC.storageRead, "local")).toEqual({
      "dsh.sidebar-right.v1.s1": "{}\n",
    });
    expect(await call(DESKTOP_IPC.storageRead, "session")).toEqual({ tab: "b" });
    await call(DESKTOP_IPC.storageWrite, "local", "dsh.sidebar-right.v1.s1", null);
    expect(await call(DESKTOP_IPC.storageRead, "local"), "写 null 没删掉").toEqual({});
    await host.dispose();
  });

  test("② 不同 appId：同一个 store、同一个键各写各的，谁也读不到谁", async () => {
    const userData = await tempUserData();
    const a = fakeIpc();
    const hostA = await installStorage({
      electron: { ipcMain: a.ipcMain },
      userData,
      appId: "app-a",
    });
    await a.call(DESKTOP_IPC.storageWrite, "local", "theme", "dark");
    // 先让 A 落盘：B 之后读的是**同一份文件**，隔离只能来自键里的 appId。
    await hostA.flush();
    const b = fakeIpc();
    const hostB = await installStorage({
      electron: { ipcMain: b.ipcMain },
      userData,
      appId: "app-b",
    });
    expect(
      await b.call(DESKTOP_IPC.storageRead, "local"),
      "B 读到了 A 的数据：键里没有 appId（换端口照样会串）",
    ).toEqual({});
    await b.call(DESKTOP_IPC.storageWrite, "local", "theme", "light");
    await hostB.flush();
    expect(await a.call(DESKTOP_IPC.storageRead, "local"), "B 的写污染了 A").toEqual({
      theme: "dark",
    });
    // 盘上是同一个文件里的两个桶（同一个 userData，两个人共用一份文件）。
    expect(JSON.parse(await readFile(join(userData, STORAGE_FILE), "utf8"))).toEqual({
      "app-a": { local: { theme: "dark" }, session: {} },
      "app-b": { local: { theme: "light" }, session: {} },
    });
    await hostA.dispose();
    await hostB.dispose();
  });

  test("③ write 同步返回：不等落盘就能读到新值（去抖还没到期，文件都还没有）", async () => {
    const userData = await tempUserData();
    const { ipcMain, call } = fakeIpc();
    // 去抖给得足够长：这条用例里它不会到期，所以读到的只能是内存。
    const host = await installStorage({
      electron: { ipcMain },
      userData,
      appId: APP,
      debounceMs: 60_000,
    });
    await call(DESKTOP_IPC.storageWrite, "local", "k", "v");
    expect(await call(DESKTOP_IPC.storageRead, "local")).toEqual({ k: "v" });
    expect(
      await fileExists(join(userData, STORAGE_FILE)),
      "写完就落盘了：同步语义没了（渲染侧的 setItem 会等 IO）",
    ).toBe(false);
    await host.dispose();
  });

  test("④ 落盘与预载：去抖到期文件里有值；新实例读同一文件能读回来", async () => {
    const userData = await tempUserData();
    const file = join(userData, STORAGE_FILE);
    const first = fakeIpc();
    const host = await installStorage({
      electron: { ipcMain: first.ipcMain },
      userData,
      appId: APP,
      debounceMs: 5,
    });
    await first.call(DESKTOP_IPC.storageWrite, "local", "dsh.theme.v1", '{"mode":"dark"}');
    // 不调 flush：这里判的是「去抖到期**自己**写下去」。
    await waitFor(async () => {
      const raw = await readFile(file, "utf8").catch(() => "");
      return raw.includes("dsh.theme.v1");
    }, 1000);
    // 重启（换端口时页面换个 origin，但主进程与这份文件不变）：新实例预载读得到。
    const second = fakeIpc();
    const restarted = await installStorage({
      electron: { ipcMain: second.ipcMain },
      userData,
      appId: APP,
    });
    expect(await second.call(DESKTOP_IPC.storageRead, "local"), "重启后读不到：没有预载").toEqual({
      "dsh.theme.v1": '{"mode":"dark"}',
    });
    await restarted.dispose();
    await host.dispose();
  });

  test("磁盘上的文件坏一层就丢一层（外部输入）；未知 store 直接拒", async () => {
    const userData = await tempUserData();
    const file = join(userData, STORAGE_FILE);
    await writeFile(
      file,
      JSON.stringify({ "app-a": { local: { bad: 1, good: "v" }, session: "nope" }, junk: 3 }),
      "utf8",
    );
    const { ipcMain, call } = fakeIpc();
    const host = await installStorage({ electron: { ipcMain }, userData, appId: "app-a" });
    expect(await call(DESKTOP_IPC.storageRead, "local"), "非字符串的值没有滤掉").toEqual({
      good: "v",
    });
    expect(await call(DESKTOP_IPC.storageRead, "session")).toEqual({});
    await expect(call(DESKTOP_IPC.storageWrite, "elsewhere", "k", "v")).rejects.toThrow(
      "local / session",
    );
    await host.dispose();
  });
});
