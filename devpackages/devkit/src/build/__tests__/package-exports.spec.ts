// 出口清单的**写回行为**：从构建结果（入口 → 产物文件）推导 `exports` / `publishConfig.exports`，
// 并按 `private` 分档。判据是「产物齐了写什么、private 写不写发布态」。
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { jsonRecordOf, propertyOf, recordOfOrUndefined, recordOrEmpty, stringOf } from "../../shape.ts";
import { onTestFinished } from "vitest";
import { writeBuildManifest, writePackageManifest } from "../package-exports.ts";
import { jsExpr } from "../patch-expr.ts";

// 表达式只取源文本、不在这里求值：这两个替身只为让源文本长得像真配置（真 `dshHomePath` 归上游包，
// 表达式的作用域是 loader ctx —— 上游用 `with (ctx)` 求值）。
function dshHomePath(): string {
  throw new Error("dshHomePath 不该在构建期被调用");
}
const ctx = { disabled: true };

const ENTRIES = {
  index: "./src/index.ts",
  rows: "./src/rows.ts",
  client: "./src/client/index.ts",
};

const ARTIFACTS = {
  index: ["index.mjs"],
  rows: ["rows.mjs"],
  client: ["client.mjs", "client.cjs"],
};

async function makePackage(extra: Record<string, unknown> = {}): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "devkit-package-exports-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify({ name: "@local/devkit-exports-fixture", private: false, type: "module", ...extra }, null, 2)}\n`,
  );
  return directory;
}

async function manifestOf(directory: string): Promise<Record<string, unknown>> {
  return jsonRecordOf(await readFile(join(directory, "package.json"), "utf8"), "package.json");
}

async function withHarnessVersion(version: string | undefined, run: () => Promise<void>) {
  if (version !== undefined) process.env["DEEPSEEK_HARNESS_VERSION"] = version;
  try {
    await run();
  } finally {
    delete process.env["DEEPSEEK_HARNESS_VERSION"];
  }
}

describe("client 出口", () => {
  test("发布态只有 CJS 工厂（dsh 读字节的那份），顶层 exports 不含", async () => {
    const directory = await makePackage();
    await writeBuildManifest(directory, {
      entries: ENTRIES,
      artifacts: ARTIFACTS,
      clientEntry: "client",
    });
    const manifest = await manifestOf(directory);
    const published = recordOfOrUndefined(propertyOf(manifest["publishConfig"], "exports"));
    expect(published?.["./client"]).toEqual({ default: "./dist/client.cjs" });
    expect(recordOrEmpty(manifest["exports"])["."]).toBe("./src/index.ts");
  });
});

describe("private 分档", () => {
  test("private 包只写 exports，不写 publishConfig / engines.dsh", async () => {
    const directory = await makePackage({ private: true });
    await withHarnessVersion("0.2.1-alpha.5", async () => {
      await writeBuildManifest(directory, { entries: ENTRIES, artifacts: ARTIFACTS });
    });
    const manifest = await manifestOf(directory);
    expect(manifest["publishConfig"]).toBeUndefined();
    expect(manifest["engines"]).toBeUndefined();
    expect(recordOrEmpty(manifest["exports"])["."]).toBe("./src/index.ts");
  });

  test("public 包写发布态清单与 engines.dsh", async () => {
    const directory = await makePackage();
    await withHarnessVersion("0.2.1-alpha.5", async () => {
      await writeBuildManifest(directory, { entries: ENTRIES, artifacts: ARTIFACTS });
    });
    const manifest = await manifestOf(directory);
    expect(manifest["publishConfig"]).toBeDefined();
    expect(stringOf(manifest["engines"], "dsh")).toBe(">= 0.2.1-alpha.5 < 0.2.2");
  });
});

describe("bundle 包的出口形态", () => {
  test("顶层 exports 是空对象；发布态只有 default（无 types）+ package.json + patch + client", async () => {
    const directory = await makePackage();
    await writeBuildManifest(directory, {
      entries: { index: "./src/dsh-bundle.ts", client: "./src/dsh-bundle.client.ts" },
      artifacts: { index: ["index.mjs"], client: ["client.cjs"] },
      clientEntry: "client",
      // bundle 包不出声明（行入口没有类型消费面）。
      declarationFiles: () => [],
      bundle: { rows: [{ id: "session-store", disabled: true }] },
    });
    const manifest = await manifestOf(directory);
    expect(manifest["exports"]).toEqual({});
    const published = recordOfOrUndefined(propertyOf(manifest["publishConfig"], "exports"));
    expect(published?.["."]).toEqual({ default: "./dist/index.mjs" });
    expect(published?.["./package.json"]).toBe("./package.json");
    expect(published?.["./client"]).toEqual({ default: "./dist/client.cjs" });
    expect(published?.["./cordis.patch.yml"]).toBe("./dist/cordis.patch.yml");
    expect(JSON.stringify(published)).not.toContain("types");
  });

  // dsh 读已装包的插件面（上游 app-boot/src/package-meta.ts:179）：`<包>/locale/en.json` 走 exports 解析。
  // bundle 包顶层 exports 恒为空对象，locale 只进发布态——少写这一条，装在 dsh 里的包读不到展示文本。
  test("包根有 locale/en.json 时发布态带上 ./locale/*.json，顶层 exports 仍是空对象", async () => {
    const directory = await makePackage();
    await mkdir(join(directory, "locale"), { recursive: true });
    await writeFile(join(directory, "locale", "en.json"), "{}\n");
    await writeBuildManifest(directory, {
      entries: { index: "./src/dsh-bundle.ts" },
      artifacts: { index: ["index.mjs"] },
      bundle: { rows: [{ id: "session-store", disabled: true }] },
    });
    const manifest = await manifestOf(directory);
    expect(manifest["exports"]).toEqual({});
    const published = recordOfOrUndefined(propertyOf(manifest["publishConfig"], "exports"));
    expect(published?.["./locale/*.json"]).toBe("./locale/*.json");
  });

  test("只有空 locale 目录时不写这条", async () => {
    const directory = await makePackage();
    await mkdir(join(directory, "locale"), { recursive: true });
    await writeBuildManifest(directory, {
      entries: { index: "./src/dsh-bundle.ts" },
      artifacts: { index: ["index.mjs"] },
      bundle: { rows: [{ id: "session-store", disabled: true }] },
    });
    const manifest = await manifestOf(directory);
    const published = recordOfOrUndefined(propertyOf(manifest["publishConfig"], "exports"));
    expect(published?.["./locale/*.json"]).toBeUndefined();
  });
});

describe("没有产物形态的出口", () => {
  test("样式 / 资产出口原样进发布态，源码面的漏产物不被抄成源码路径", async () => {
    const directory = await makePackage({
      exports: {
        ".": "./src/index.ts",
        "./brand-font.css": "./src/styles/brand-font.css",
        "./missing": "./src/missing.ts",
      },
    });
    await writeBuildManifest(directory, {
      entries: { index: "./src/index.ts", missing: "./src/missing.ts" },
      artifacts: { index: ["index.mjs"] },
    });
    const manifest = await manifestOf(directory);
    const published = recordOfOrUndefined(propertyOf(manifest["publishConfig"], "exports"));
    expect(published?.["./brand-font.css"]).toBe("./src/styles/brand-font.css");
    expect(published?.["."]).toBe("./dist/index.mjs");
    expect(published?.["./missing"]).toBeUndefined();
  });
});

describe("bundle patch", () => {
  test("行声明的 id / disabled / config 落成 patch，清单写 dsh.bundle.patch", async () => {
    const directory = await makePackage();
    await writeBuildManifest(directory, {
      entries: ENTRIES,
      artifacts: ARTIFACTS,
      bundle: { rows: [{ id: "session-store", disabled: true, config: { backend: "rdb" } }] },
    });
    const patch = await readFile(join(directory, "dist", "cordis.patch.yml"), "utf8");
    expect(patch).toContain("- id: session-store");
    expect(patch).toContain("disabled: true");
    expect(patch).toContain('config: {"backend":"rdb"}');
    const manifest = await manifestOf(directory);
    expect(manifest["dsh"]).toEqual({ bundle: { patch: "./dist/cordis.patch.yml" } });
    // bundle 包的顶层 `exports` 是空对象；patch 是发布产物，只在 `publishConfig.exports` 里。
    expect(manifest["exports"]).toEqual({});
    const published = recordOfOrUndefined(propertyOf(manifest["publishConfig"], "exports"));
    expect(published?.["./cordis.patch.yml"]).toBe("./dist/cordis.patch.yml");
  });
});

// patch 里的表达式节点：rows 里写 jsExpr(() => dshHomePath())，产物里必须是 !!js dshHomePath() ——
// 值若在构建期求值，发布物就带着构建机的路径。判据只认 !!js：!js 在上游是未知标签（解析期报错），
// 所以这里同时断言产物里没有单 ! 的那个写法。
describe("bundle patch 的 !!js 表达式", () => {
  test("jsExpr 取函数体的源文本，不求值", () => {
    expect(jsExpr(() => dshHomePath())).toEqual({ __jsExpr: "dshHomePath()" });
    expect(
      jsExpr(() => {
        return "x" + process.env.DSH_HOME;
      }),
    ).toEqual({
      __jsExpr: '"x" + process.env.DSH_HOME',
    });
  });

  test("带参数或不止一条语句的函数拒绝（取不出一条表达式）", () => {
    // 声明了一个可选参数：源文本里带参数，取不出一条「无参函数体」的表达式。
    expect(() => jsExpr((home?: string) => home)).toThrow(/无参函数/u);
    expect(() =>
      jsExpr(() => {
        const home = 1;
        return home;
      }),
    ).toThrow(/一条表达式/u);
  });

  test("表达式节点在 dist/cordis.patch.yml 里写成 !!js（嵌在对象 / 数组里也照写）", async () => {
    const directory = await makePackage();
    await writeBuildManifest(directory, {
      entries: ENTRIES,
      artifacts: ARTIFACTS,
      bundle: {
        rows: [
          {
            insert: [
              {
                id: "better-session",
                name: "@morlay/better-session",
                config: {
                  type: "sqlite",
                  path: jsExpr(() => dshHomePath()),
                  limits: { journalMode: jsExpr(() => process.env.JOURNAL_MODE) },
                  extra: ["a", jsExpr(() => process.cwd())],
                },
              },
            ],
          },
          { id: "session-query-sqlite", disabled: true },
          { id: "tool-pwsh", disabled: jsExpr(() => process.platform === "win32") },
        ],
      },
    });
    const patch = await readFile(join(directory, "dist", "cordis.patch.yml"), "utf8");
    // 静态值仍是一行 JSON：机器无关的值不该被转成另一种写法。
    expect(patch).toContain('name: "@morlay/better-session"');
    expect(patch).toContain("- id: session-query-sqlite\n  disabled: true");
    // 表达式节点：块状 YAML 里写 !!js <表达式>，嵌在对象与数组里也照写。
    expect(patch).toContain("!!js dshHomePath()");
    expect(patch).toContain("journalMode: !!js process.env.JOURNAL_MODE");
    expect(patch).toContain("- !!js process.cwd()");
    expect(patch).toContain('disabled: !!js process.platform === "win32"');
    // 上游只认 !!js：单 ! 的写法在解析期就是未知标签。
    expect(patch).not.toMatch(/(?<!!)!js /u);
  });

  test("以 ! 开头的表达式写成双引号标量（否则产物里会出现上游不认的 !js）", async () => {
    const directory = await makePackage();
    await writeBuildManifest(directory, {
      entries: ENTRIES,
      artifacts: ARTIFACTS,
      bundle: {
        rows: [
          { insert: [{ id: "row", name: "plugin", config: { off: jsExpr(() => !ctx.disabled) } }] },
        ],
      },
    });
    const patch = await readFile(join(directory, "dist", "cordis.patch.yml"), "utf8");
    expect(patch).toContain('off: !!js "!ctx.disabled"');
    expect(patch).not.toMatch(/(?<!!)!js /u);
  });

  test("静态 config 的输出与改动前逐字相同（一行 JSON）", async () => {
    const directory = await makePackage();
    await writeBuildManifest(directory, {
      entries: ENTRIES,
      artifacts: ARTIFACTS,
      bundle: {
        rows: [{ insert: [{ id: "session-store", name: "plugin", config: { type: "sqlite" } }] }],
      },
    });
    const patch = await readFile(join(directory, "dist", "cordis.patch.yml"), "utf8");
    expect(patch).toContain('      config: {"type":"sqlite"}');
    expect(patch).not.toContain("!!js");
  });

  test("写着函数而不是 jsExpr 的值在构建期失败（别让发布物里静默丢字段）", async () => {
    const directory = await makePackage();
    await expect(
      writeBuildManifest(directory, {
        entries: ENTRIES,
        artifacts: ARTIFACTS,
        bundle: { rows: [{ id: "session-store", config: { path: () => "/tmp/x" } }] },
      }),
    ).rejects.toThrow(/jsExpr/u);
  });
});

// `repository` 三件套由调用方从根清单派生（`repository.ts`）：这里只判「发布包写、private 不写」。
describe("repository 三件套", () => {
  const repository = {
    type: "git",
    url: "https://github.com/morlay/zephyr.git",
    directory: "packages/x/y",
  };

  test("发布包写 type / url / directory（url 一处真源，directory 是该包相对仓库根的路径）", async () => {
    const directory = await makePackage();
    await writeBuildManifest(directory, { entries: ENTRIES, artifacts: ARTIFACTS, repository });
    expect((await manifestOf(directory))["repository"]).toEqual(repository);
  });

  test("private 包不写（不进 registry，是死字段）", async () => {
    const directory = await makePackage({ private: true });
    await writeBuildManifest(directory, { entries: ENTRIES, artifacts: ARTIFACTS, repository });
    expect((await manifestOf(directory))["repository"]).toBeUndefined();
  });
});

describe("writePackageManifest（数据包）", () => {
  test("固定面按文件存在性补，engines.dsh 照写", async () => {
    const directory = await makePackage({ dsh: { bundle: { patch: "./cordis.patch.yml" } } });
    await writeFile(join(directory, "cordis.patch.yml"), "# patch\n");
    await mkdir(join(directory, "locale"), { recursive: true });
    await writeFile(join(directory, "locale", "en.json"), "{}\n");
    await withHarnessVersion("0.2.1-alpha.5", async () => {
      await writePackageManifest(directory);
    });
    const manifest = await manifestOf(directory);
    // patch 是发布产物（只进发布态）；locale 就在包根，顶层照列。
    expect(manifest["exports"]).toEqual({
      "./package.json": "./package.json",
      "./locale/*.json": "./locale/*.json",
    });
    expect(manifest["publishConfig"]).toEqual({
      exports: {
        "./package.json": "./package.json",
        "./cordis.patch.yml": "./cordis.patch.yml",
        "./locale/*.json": "./locale/*.json",
      },
    });
    expect(manifest["engines"]).toEqual({ dsh: ">= 0.2.1-alpha.5 < 0.2.2" });
  });
});