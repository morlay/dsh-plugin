import { describe, expect, test } from "@morlay/zephyr/testing";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { onTestFinished } from "vitest";
import { join } from "node:path";
import { bootstrapApplication } from "@morlay/zephyr";

import { Federation } from "../federation.contract.ts";
import { BUNDLER_REV } from "../bundle.ts";
import { FederationDefault } from "@morlay/zephyr-dev/testing";
import { AppEnv } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";

/** fixtures 根（`fixture-row` / `fixture-cjs` 等假包住在这里）。 */
const FIXTURES = new URL("./fixtures/", import.meta.url).pathname;

/**
 * 本用例的临时目录（用完删）。
 * @returns 目录路径。
 */
async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dsh-fed-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

/**
 * 每个用例一份装配（只读 `depsUrl` 的解析面，装配便宜；用完随用例卸）。
 * @param fixtures - 装配根（假包的宿主）；缺省用仓库里的 fixtures。
 * @returns `Federation` 的实现面。
 */
async function federationOf(fixtures: string = FIXTURES): Promise<FederationDefault> {
  // 装配根指假包的宿主，数据根与缓存走本用例的临时目录。
  const app = await bootstrapApplication({
    providers: [
      {
        provide: AppEnv,
        useValue: createTestingAppEnv({
          root: await temporaryRoot(),
          profileDir: fixtures,
          workingDirectory: fixtures,
        }),
      },
      FederationDefault,
    ],
  });
  onTestFinished(() => app.dispose());
  return app.get(Federation) as FederationDefault;
}

/**
 * 造一份「最近那份清单读不出来」的树（与 fixtures 里那份同构，只有一处不同：引用方的 `package.json`
 * 是个**同名目录**，存在但读不出来）。
 *
 * 用它当故障注入：`readFile` 拿到的是 EISDIR（**不是** ENOENT），也就是「这一次读失败」——
 * EACCES / EBUSY / 瞬时 IO 错都走同一条分支，且换机器也一样（不需要改权限，root 下也成立）。
 * @returns 装配根与引用方文件路径。
 */
async function unreadableImporterTree(): Promise<{ fixtures: string; importer: string }> {
  const fixtures = await mkdtemp(join(tmpdir(), "dsh-fed-unreadable-"));
  onTestFinished(() => rm(fixtures, { recursive: true, force: true }));
  await writeFile(
    join(fixtures, "package.json"),
    JSON.stringify({ name: "fixture-profile", version: "0.0.0" }),
    "utf8",
  );
  const consumer = join(fixtures, "packages", "consumer");
  await mkdir(join(consumer, "package.json"), { recursive: true });
  const nested = join(consumer, "node_modules", "fixture-nested-exports");
  await mkdir(nested, { recursive: true });
  await writeFile(
    join(nested, "package.json"),
    JSON.stringify({ name: "fixture-nested-exports", version: "4.0.0", exports: "./index.js" }),
    "utf8",
  );
  return { fixtures, importer: join(consumer, "src", "index.ts") };
}

describe("FederationDefault.depsUrl", () => {
  test("裸包名 → `<pkg>@<ver>/index.js`（版本取包清单）", async () => {
    const federation = await federationOf();
    expect(await federation.depsUrl("fixture-row")).toBe(
      `/_zephyr/@modules/fixture-row@2.0.0/index.js?v=${BUNDLER_REV}`,
    );
  });

  test("子路径 → `<pkg>@<ver>/<subpath>.js`（不再拒绝子路径）", async () => {
    const federation = await federationOf();
    expect(await federation.depsUrl("fixture-cjs/jsx-dev-runtime")).toBe(
      `/_zephyr/@modules/fixture-cjs@1.0.0/jsx-dev-runtime.js?v=${BUNDLER_REV}`,
    );
  });

  test("只从**引用方**可见的包也要解析到（exports 里没有 ./package.json也一样）", async () => {
    const federation = await federationOf();
    // 这个包只住在引用方的 node_modules 里（pnpm 严格布局下的传递依赖），且它的 exports 只声明了
    // "./index.js"——按 `<name>/package.json` 去 require 会被 exports 挡住（ERR_PACKAGE_PATH_NOT_EXPORTED），
    // 于是整个包漏成 vite 的文件链（浏览器里出现 /@fs/…/node_modules/.pnpm/…）。
    expect(
      await federation.depsUrl(
        "fixture-nested-exports",
        join(FIXTURES, "packages", "consumer", "src", "index.ts"),
      ),
    ).toBe("/_zephyr/@modules/fixture-nested-exports@4.0.0/index.js?v=" + BUNDLER_REV);
  });

  test("引用方清单读不出来：抛（带路径），不吞成 undefined", async () => {
    const { fixtures, importer } = await unreadableImporterTree();
    const federation = await federationOf(fixtures);
    // 以前这条链把「这一次读失败」当成「这里没有清单」→ 基准静默降级到上一层那个清单，
    // 从错的基准解析必然 undefined：真机上就是「只从引用方可见的包」偶发解析不到，而单跑永远成功。
    await expect(federation.depsUrl("fixture-nested-exports", importer)).rejects.toThrow(
      /读不了包清单 .*consumer[/]package\.json/u,
    );
  });

  test("解析不到的包返回 undefined（不编地址）", async () => {
    const federation = await federationOf();
    expect(await federation.depsUrl("no-such-fixture")).toBeUndefined();
  });
  test("CSS 子路径也走联邦地址（brand-font.css）", async () => {
    const federation = await federationOf();
    const url = await federation.depsUrl("css-fixture/brand-font.css");
    expect(url).toBeDefined();
    expect(url).toContain("/brand-font.css");
    expect(url).toMatch(/^\/_zephyr\/@modules\/css-fixture@1\.0\.0\//);
  });
});
