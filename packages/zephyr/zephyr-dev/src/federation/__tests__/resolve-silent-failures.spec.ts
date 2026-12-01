// 解析链的两条判据：**读失败不许吞成 `undefined`**；**解析不到必须是 `undefined`**（不是抛错——那是调用方
// 退回 vite 文件链的唯一信号）。
//
// 真机现象是 `depsUrl` 在全量并行下偶尔给出 `undefined`（单跑永远成功）：读清单失败被 `catch → undefined`
// 吞掉就是其中一条路，所以「读失败」与「没有」必须在这里分开钉住。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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

  // 兜底不许猜布局：基准之上明明有 `packages/*/*` 的包，但它没被基准声明成依赖，就不是「能解析」。
  // 反过来（去扫工作区清单）会把「这个包没被声明」静默变成「能解析」，比解析失败更难查。
  test("工作区里有这个包、但基准解析不到：给 undefined，不去扫清单", async () => {
    const root = await mkdtemp(join(tmpdir(), "dsh-resolve-workspace-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const workspacePackage = join(root, "packages", "group", "undeclared");
    await mkdir(workspacePackage, { recursive: true });
    await writeFile(join(workspacePackage, "package.json"), JSON.stringify({ name: "undeclared-pkg", version: "1.0.0" }), "utf8");
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "base", version: "1.0.0" }), "utf8");

    await expect(packageRootOf(join(root, "index.ts"), "undeclared-pkg")).resolves.toBeUndefined();
  });
});
