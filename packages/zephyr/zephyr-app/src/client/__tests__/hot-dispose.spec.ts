/**
 * 判据：开发期 HMR 替换模块前，装配入口按卸载路径收尾（`import.meta.hot.dispose`）。
 *
 * 为什么要有这条：一行的 `onDispose` 只在它**被卸载**时跑；模块被 HMR 替换时没人卸载它，
 * 它在跨行共享注册表里留下的登记还在，新模块 `onInit` 再注册一次就撞 `already registered`。
 * 接线挂在装配入口上（`bootstrapClient` 传 `app.dispose`），所以两半都要咬住：
 * ① `attachHotDispose` 的语义（有 HMR 才挂、挂上就调、只发起不等待）；
 * ② 入口真的挂了它（读源码断言：这一行删掉，本用例红）。
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { vi } from "vitest";
import { attachHotDispose, type HotContext } from "../dev-hmr/hot-dispose.ts";

/** 一个假的 HMR 上下文：攒下 `dispose` 的回调，用例自己触发（模拟模块被替换）。 */
function fakeHot(): { hot: HotContext; fire: () => void; callbacks: (() => void)[] } {
  const callbacks: (() => void)[] = [];
  return {
    callbacks,
    hot: {
      dispose: (callback) => {
        callbacks.push(callback);
      },
    },
    fire: () => {
      for (const callback of callbacks) callback();
    },
  };
}

describe("HMR dispose 接线", { timeout: 10_000 }, () => {
  test("有 HMR：收尾挂在 dispose 上，触发时调一次；没触发不调", () => {
    const { hot, fire, callbacks } = fakeHot();
    const dispose = vi.fn();
    expect(attachHotDispose(hot, dispose), "挂上了").toBe(true);
    expect(callbacks.length, "只注册一个回调").toBe(1);
    expect(dispose, "没被替换时不许收尾").not.toHaveBeenCalled();
    fire();
    expect(dispose, "模块被替换 → 收尾").toHaveBeenCalledTimes(1);
  });

  test("不等待收尾完成：替换不被 dispose 的 Promise 拖住", () => {
    const { hot, fire } = fakeHot();
    let settled = false;
    const pending = new Promise<void>((resolve) => {
      void resolve;
    }).then(() => {
      settled = true;
      return undefined;
    });
    attachHotDispose(hot, () => pending);
    expect(() => fire(), "回调立刻返回，不抛").not.toThrow();
    expect(settled, "没等 Promise").toBe(false);
  });

  test("没有 HMR（生产态 / 测试）：什么都不做，返回 false", () => {
    expect(attachHotDispose(undefined, () => {})).toBe(false);
  });

  test("装配入口把 `app.dispose` 挂了上去", async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = await readFile(join(here, "..", "bootstrap-client.ts"), "utf8");
    expect(source, "入口必须经 attachHotDispose 挂收尾").toContain(
      "attachHotDispose(importMetaHot(), () => app.dispose());",
    );
  });
});
