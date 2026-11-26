// @vitest-environment happy-dom
// 判据：`StorageBackend` 真的可注入——预载走 `read`、写入走 `write`。
//
// 这条守的是「留口子」不等于「口子通」：接口加了、参数加了，但内部仍硬编码 IDB 的话，桌面壳换不了后端。
// 同时也说明「换后端不换语义」：`setItem` 依旧同步可读（内存真源），落盘只是被转给了注入的后端。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { installStorageShim, type StorageBackend } from "../storage-shim.service.ts";

/** 记下写入的假后端（不落盘）：预载给一条已有键，用来验「装的时候读了它」。 */
function recordingBackend(): StorageBackend & { readonly written: string[] } {
  const written: string[] = [];
  return {
    written,
    read: async (store) =>
      store === "local" ? new Map([["dsh.sidebar-right.v1.s1", "{}\n"]]) : new Map(),
    write: (store, key, value) => {
      written.push(`${store}:${key}=${String(value)}`);
    },
  };
}

describe("可注入的落盘后端", () => {
  test("装的时候从 read 预载，setItem 交给 write", async () => {
    const backend = recordingBackend();
    const result = await installStorageShim(backend);
    expect(result.installed, "注入了后端却装不上：安装路径还在硬编码 IDB").toBe(true);
    if (!result.installed) return;
    try {
      expect(
        window.localStorage.getItem("dsh.sidebar-right.v1.s1"),
        "没有从后端预载：刷新后读不到上次的偏好",
      ).toBe("{}\n");
      window.localStorage.setItem("probe", "x");
      expect(window.localStorage.getItem("probe"), "同步语义破了：setItem 之后读不到").toBe("x");
      expect(backend.written, "写入没有转给后端：落盘根本没发生").toContain("local:probe=x");
      window.localStorage.removeItem("probe");
      expect(backend.written, "删除没有转给后端（应当写 null）").toContain("local:probe=null");
    } finally {
      result.dispose();
    }
  });

  test("dispose 之后 window.localStorage 回到原生", async () => {
    const native = window.localStorage;
    const result = await installStorageShim(recordingBackend());
    if (!result.installed) throw new Error("注入了后端却装不上");
    expect(window.localStorage).not.toBe(native);
    result.dispose();
    expect(window.localStorage, "dispose 没还原：下一次安装会覆盖上一层").toBe(native);
  });
});
