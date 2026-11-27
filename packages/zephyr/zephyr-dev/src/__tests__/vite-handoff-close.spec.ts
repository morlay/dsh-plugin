/**
 * 判据：`ViteHandoffDefault` 收尾时**关掉** vite 那个 dev server。
 *
 * 为什么要有这条：只清引用的话，vite 的文件监听、HMR 的 WebSocket、它自己的子进程都还在——
 * 事件循环永远不空，`zephyr dev` 收尾后进程还在（只能靠 `process.exit(0)` 强退）。
 * 这条咬的是「调用发生」这一步（真句柄是否释放由 `dev-start.spec.isolate` 的真起真关兜住）。
 */
import { describe, expect, test } from "@morlay/zephyr/testing";
import { vi } from "vitest";
import { ViteHandoffDefault } from "../vite-handoff/vite-handoff.service.ts";

describe("vite handoff 收尾", { timeout: 10_000 }, () => {
  test("dispose() 关掉已起的 dev server；没起来时不抛、不空转", async () => {
    const handoff = new ViteHandoffDefault();
    const close = vi.fn(async () => {});
    // 直接把「起好的那个 handoff」塞进去（`ServerHmr` 的用例也是这条路子）。
    Object.assign(handoff, {
      started: { hmr: false, serve: () => false, transformHtml: async () => "", close },
    });
    await handoff.dispose();
    expect(close, "vite 的 server 必须被关掉").toHaveBeenCalledTimes(1);

    // 没起过 / 已经在起：不抛，也不重复关。
    const never = new ViteHandoffDefault();
    await expect(never.dispose()).resolves.toBeUndefined();
    // 重复 dispose 幂等（第二次不调第二次 close）。
    await handoff.dispose();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
