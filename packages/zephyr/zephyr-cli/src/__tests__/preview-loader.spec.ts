// 判据：`preview` 从**闭包**解析源码面 loader（与 `build` 的冒烟同一条解析），不是从仓库。
//
// 为什么要有这条：`preview` 曾经在 CLI 位置 `import "@morlay/dsh-oxc-node"`——那份永远在仓库里，
// 于是「闭包缺 loader / 版本不对」冒烟会红、preview 却绿，同一个产物两条链给出两种结论。
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { sourceLoaderPathOf } from "../commands/preview.ts";
import { tempWorkspace } from "../testing/index.ts";

/**
 * 造一个「闭包」：`package.json` + `node_modules/@morlay/dsh-oxc-node`。
 * @param withLoader - 造不造 loader 那一份。
 * @returns 闭包根。
 */
async function closure(withLoader: boolean): Promise<string> {
  const root = await tempWorkspace({});
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package.json"), `{ "name": "closure", "private": true }`, "utf8");
  if (withLoader) {
    const dir = join(root, "node_modules", "@morlay", "dsh-oxc-node");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "package.json"),
      `{ "name": "@morlay/dsh-oxc-node", "version": "0.0.0", "exports": { ".": "./register.mjs" } }`,
      "utf8",
    );
    await writeFile(join(dir, "register.mjs"), "export {};\n", "utf8");
  }
  return root;
}

describe("preview 的 loader 归属", () => {
  test("解析到闭包里那一份（不是仓库那份）", async () => {
    const root = await closure(true);
    const entry = sourceLoaderPathOf(root);
    expect(entry.startsWith(join(root, "node_modules")), "必须指向闭包里的 loader").toBe(true);
    expect(entry.endsWith("register.mjs")).toBe(true);
  });

  test("闭包缺 loader：CliError 点名目录", async () => {
    const root = await closure(false);
    expect(() => sourceLoaderPathOf(root)).toThrow(/@morlay\/dsh-oxc-node/u);
    expect(() => sourceLoaderPathOf(root)).toThrow(/node_modules/u);
  });
});
