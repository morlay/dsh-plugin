// @vitest-environment happy-dom
// 判据：`installMemoryStorage()` 的**隔离与还原**。
//
// 为什么需要它：产品里 `bootstrapClient` 先 `installStorageShim()`，所以 `localStorage` 一直是 shim；
// 测试没装就会落到 happy-dom 的原生 `localStorage`——那是**跨用例共享**的，右栏布局之类的持久化会跨装配泄漏。
// 所以补一个不依赖 `indexedDB` 的内存版（happy-dom 没有 `indexedDB`），并在这里钉住它真的「一份一表、可还原」。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { installMemoryStorage } from "../storage-shim.service.ts";

describe("内存版 storage shim", () => {
  test("同步语义：装完 setItem 立刻 getItem 读得到", () => {
    const restore = installMemoryStorage();
    try {
      window.localStorage.setItem("k", "v");
      expect(window.localStorage.getItem("k")).toBe("v");
    } finally {
      restore();
    }
  });

  test("隔离：还原后再装一份，看不到上一份写的键", () => {
    const first = installMemoryStorage();
    window.localStorage.setItem("leak", "1");
    first();
    const second = installMemoryStorage();
    try {
      expect(
        window.localStorage.getItem("leak"),
        "第二份 shim 读到了第一份的键：`window.localStorage` 是全局单例，装的时候必须各自新建内存表",
      ).toBeNull();
    } finally {
      second();
    }
  });

  test("还原：restore() 之后回到原生 localStorage（shim 的键不再可见）", () => {
    const native = window.localStorage;
    const restore = installMemoryStorage();
    const shimmed = window.localStorage;
    expect(shimmed, "shim 没装上：defineProperty 被忽略").not.toBe(native);
    shimmed.setItem("shim-only", "1");
    restore();
    expect(window.localStorage, "restore() 没还原：下一次安装会覆盖上一层").toBe(native);
    expect(window.localStorage.getItem("shim-only"), "原生的键被 shim 污染了").toBeNull();
  });
});
