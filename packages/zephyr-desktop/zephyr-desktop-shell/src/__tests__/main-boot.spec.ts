// 判据：宿主 env 守卫必须在 `main.ts` 的**第一件事**上装。
//
// 它失效时**没有任何运行时症状**：子进程照常起，只是丢了 asar 之后才出事，而那时现场离这里很远
// （runner 起不来 / MODULE_NOT_FOUND）。所以「接线被删掉」只能靠这条判据咬住——读源文本是因为
// `main.ts` 是 Electron 入口：跑它得有内置 `electron` 模块。
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "@morlay/zephyr/testing";

/** `main.ts` 的路径（本用例在 `src/__tests__/` 下两层）。 */
const MAIN_SOURCE = join(dirname(fileURLToPath(import.meta.url)), "..", "main.ts");

describe("壳的引导顺序", () => {
  test("env 守卫在 loader 与其余环境接缝之前装上（注掉那一行必红）", async () => {
    const lines = (await readFile(MAIN_SOURCE, "utf8")).split("\n");
    /** 第一处**不是注释**的命中行号；找不到给 -1。 */
    const lineOf = (needle: string): number =>
      lines.findIndex((line) => line.includes(needle) && !line.trimStart().startsWith("//"));
    const guard = lineOf("guardHostEnv()");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(lineOf("await import(loaderPackage)"));
    expect(guard).toBeLessThan(lineOf("process.env.DSH_SOURCE_LOADER"));
  });
});
