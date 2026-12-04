// 判据：preload 必须是**被构建的入口**。
//
// **`devkit build` 的 `planOf` 只从 `package.json` 的 `exports` 推导入口**（`devpackages/devkit/src/build/compile.ts`），
// 没进出口的源文件不进 `dist/`。所以 preload 一旦不是出口，`dist/preload.mjs` 就不存在——而窗口照开，
// Electron 只在渲染进程控制台写一句 "Unable to load preload script"：壳的四张桥与 `<html data-platform>`
// 全都不在（桌面里没有浏览器面板、macOS 拖不动窗口、darwin 样式不生效）。判的是「构建会产出它」，
// 不是产物本身（产物在 `dist/`，用例不该依赖构建跑过）。
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { isRecord, jsonRecordOf, propertyOf } from "../shape.ts";

/** 包目录（本用例在 `src/__tests__/` 下两层）。 */
const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** 读清单（构建写回的那一份）。 */
async function manifestOf(): Promise<{
  readonly exports?: Record<string, unknown>;
  readonly publishConfig?: { readonly exports?: Record<string, unknown> };
}> {
  const manifest = jsonRecordOf(
    await readFile(join(PACKAGE_DIR, "package.json"), "utf8"),
    "package.json",
  );
  const exports = propertyOf(manifest, "exports");
  const publishConfig = propertyOf(manifest, "publishConfig");
  const publishExports = propertyOf(publishConfig, "exports");
  return {
    ...(isRecord(exports) ? { exports } : {}),
    ...(isRecord(publishExports) ? { publishConfig: { exports: publishExports } } : {}),
  };
}

describe("壳的构建入口", () => {
  test("preload 是包的出口：构建据此产出 dist/preload.mjs", async () => {
    const manifest = await manifestOf();
    expect(manifest.exports).toHaveProperty("./preload");
    expect(manifest.exports?.["./preload"]).toBe("./src/preload.ts");
  });

  test("发布态出口指到 preload 的产物（窗口的 preload 就是它）", async () => {
    const manifest = await manifestOf();
    const published = manifest.publishConfig?.exports?.["./preload"];
    expect(manifest.publishConfig?.exports).toHaveProperty("./preload");
    expect(JSON.stringify(published)).toContain("dist/preload.mjs");
    expect(published).toEqual({ types: "./dist/preload.d.mts", default: "./dist/preload.mjs" });
  });
});
