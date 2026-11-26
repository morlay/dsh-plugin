// 判据：页面侧的 storage 后端与它的 preload 桥。
//
// ① 桥只转发（两个意图各自落到自己的通道，参数原样过去）；
// ② 后端 `write` **同步返回**（`setItem` 是同步 API：绝不能让写盘等 IPC）；
// ③ `read` 把过桥的普通对象装成 `Map`（代理直接拿它当真源）；没有桥时 `read` 拒（installStorageShim 据此回落原生）。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { DESKTOP_IPC } from "../ipc.ts";
import { desktopStorageBackend, type DesktopStorageHost } from "../storage-backend.ts";
import { storageBridgeOf, type StorageIpcLike } from "../storage-bridge.ts";

describe("storage 的 preload 桥（只转发）", () => {
  test("读 / 写各自落到自己的通道，参数原样过去", async () => {
    const calls: string[] = [];
    const ipc: StorageIpcLike = {
      invoke: async (channel, ...args) => {
        calls.push(`${channel}:${JSON.stringify(args)}`);
        return channel === DESKTOP_IPC.storageRead ? { k: "v" } : undefined;
      },
    };
    const bridge = storageBridgeOf(ipc);
    expect(await bridge.read("local")).toEqual({ k: "v" });
    await bridge.write("local", "k", null);
    expect(calls).toEqual([
      `${DESKTOP_IPC.storageRead}:["local"]`,
      `${DESKTOP_IPC.storageWrite}:["local","k",null]`,
    ]);
  });

  test("过桥的返回不可信：不是字符串表就当空（读不到 = 空表）", async () => {
    const bridge = storageBridgeOf({ invoke: async () => ({ k: 1, ok: "v" }) });
    expect(await bridge.read("session")).toEqual({ ok: "v" });
    expect(await storageBridgeOf({ invoke: async () => "nope" }).read("local")).toEqual({});
  });
});

describe("页面侧后端（给 installStorageShim）", () => {
  test("write 同步返回：IPC 还挂着没回，它已经返回 undefined", () => {
    const written: string[] = [];
    const host: DesktopStorageHost = {
      __DSH_STORAGE__: {
        read: async () => ({}),
        // 永不 resolve 的写：如果后端 await 了它，这条用例会挂死（而不是断言失败）。
        write: (store, key, value) => {
          written.push(`${store}:${key}=${String(value)}`);
          return new Promise<void>(() => {});
        },
      },
    };
    expect(desktopStorageBackend(host).write("local", "k", "v")).toBeUndefined();
    expect(written).toEqual(["local:k=v"]);
  });

  test("read 把普通对象装成 Map（代理直接拿 Map 当真源）", async () => {
    const backend = desktopStorageBackend({
      __DSH_STORAGE__: {
        read: async (store) => (store === "local" ? { a: "1" } : {}),
        write: async () => {},
      },
    });
    const local = await backend.read("local");
    expect(local).toBeInstanceOf(Map);
    expect([...local]).toEqual([["a", "1"]]);
    expect(await backend.read("session")).toEqual(new Map());
  });

  test("没有 __DSH_STORAGE__：read 拒（installStorageShim 据此回落原生）", async () => {
    await expect(desktopStorageBackend({}).read("local")).rejects.toThrow("__DSH_STORAGE__");
  });
});
