// 判据：解析链上**不许把读失败吞成 undefined**，也不许让不同基准目录共用一份索引。
//
// 真机现象是 `depsUrl` 在全量并行下偶尔给出 `undefined`（单跑永远成功）。两条路都能造成它：
// ① 读清单失败被 `catch → undefined` 吞掉；② 工作区索引是一份**全局单次缓存**，谁先调谁决定「仓库根」，
//   `isolate: false` 的 worker 里多个 spec 共享进程 ⇒ 后调的调用方拿到别人那份索引。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { manifestOf, packageRootOf } from "../../internal/resolve.ts";

describe("解析链的静默失败", () => {
  test("包清单坏掉：抛（带路径），不吞成「没有清单」", async () => {
    const root = await mkdtemp(join(tmpdir(), "dsh-resolve-broken-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, "package.json"), "{ 这不是 JSON", "utf8");

    await expect(manifestOf(root)).rejects.toThrow(/不是合法 JSON.*package\.json/u);
  });

  test("目录里没有清单：给 undefined（那是正常的「没有」，不是读失败）", async () => {
    const root = await mkdtemp(join(tmpdir(), "dsh-resolve-empty-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));

    await expect(manifestOf(root)).resolves.toBeUndefined();
    // 同一件事走解析入口：解析不到就是 undefined（调用方据此退回 vite 的文件链）。
    await expect(packageRootOf(join(root, "index.ts"), "no-such-package")).resolves.toBeUndefined();
  });
});
