// 判据：宿主 env 守卫必须在 `main.ts` 挂 loader **之前**装上。
//
// 它失效时**没有任何运行时症状**：子进程照常起，只是丢了 asar 之后才出事，而那现场离这里很远
// （runner 起不来 / MODULE_NOT_FOUND）。所以「接线被删掉」只能靠这条判据咬住——读源文本是因为
// `main.ts` 是 Electron 入口：跑它得有内置 `electron` 模块。只钉这一条顺序，不钉别的文本。
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "@morlay/zephyr/testing";

/** `main.ts` 的路径（本用例在 `src/__tests__/` 下两层）。 */
const MAIN_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "..", "main.ts");

/** 挂 loader 的那一句（`main.ts` 里唯一的 `await import(loaderPackage)`）。 */
const LOADER_IMPORT = "await import(loaderPackage)";

/** 真正的调用语句（不是注释里提到它的那一行）。 */
const GUARD_CALL = "guardHostEnv()";

describe("壳的引导顺序", () => {
  test("env 守卫在挂 loader 之前装上（注掉那一行必红）", async () => {
    const lines = (await readFile(MAIN_SOURCE, "utf8")).split("\n");
    /** 第一处**不是注释**的命中行号；找不到给 -1。 */
    const lineOf = (needle: string): number =>
      lines.findIndex((line) => line.includes(needle) && !line.trimStart().startsWith("//"));
    const guard = lineOf(GUARD_CALL);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(lineOf(LOADER_IMPORT));
  });
});
