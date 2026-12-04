import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInThisContext } from "node:vm";
import { rolldown } from "rolldown";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { propertyOf, stringRecordOf } from "../../shape.ts";
import { onTestFinished } from "vitest";
import { bundleClientFactory } from "../cordis-client.ts";
import { cssInlinePlugins } from "../css.ts";

// 插件 id：与现场打包的 `name` 同义，写入注入 style tag 的 `data-plugin*` 属性。
const PLUGIN_ID = "@local/devkit-css-fixture";

const FIXTURE_ENTRY = `import classes from "./styles/Fixture.module.css";
import inlined from "./styles/inline-only.css?inline";
import "./styles/global.css";
import "./styles/Whale.module.css";
export { classes, inlined };
`;

const MODULE_CSS = `.root { color: red; }
.title { font-weight: bold; }
`;

const GLOBAL_CSS = `body { margin: 0; }
`;

const INLINE_CSS = `:root { --gap: 4px; }
`;

// 掩膜图：`@supports` 内层 + `mask` 简写引用一张大图（≥ 4KB → 走资产文件而不是内联）。
const WHALE_CSS = `@supports (mask-mode: alpha) and (mask-image: url('')) {
  .whale { mask: url('./big.png') center / 100% 100% no-repeat; }
}
`;

interface Registered {
  id: string;
  factory: (require: (id: string) => unknown) => Record<string, unknown>;
}

// 在 happy-dom 里执行注册脚本，取出 `__ModuleLoader__.load` 手递的工厂并调用：注入的 `<style>`
// 与 class 映射只在工厂执行时出现，纯文本断言看不到。
function runFactory(code: string): Record<string, unknown> {
  const registered: Registered[] = [];
  Reflect.set(window, "__ModuleLoader__", {
    load(options: Registered): void {
      registered.push(options);
    },
  });
  runInThisContext(code);
  const host = registered[0];
  if (registered.length !== 1 || host === undefined)
    throw new Error(`expected exactly 1 factory, got ${registered.length}`);
  return host.factory(() => {
    throw new Error("fixture imports nothing external");
  });
}

// 产物里残留的样式 import：内联成功则一个都不该有。
function styleImports(code: string): string[] {
  return [...code.matchAll(/require\((["'])([^"']*\.css[^"']*)\1\)/g)].map(
    (match) => match[2] ?? "",
  );
}

// 注入的 style tag 文本，未注入时为 undefined。
function injectedCss(fileName: string): string | undefined {
  return (
    document.querySelector(`style[data-plugin-css="${PLUGIN_ID}/${fileName}"]`)?.textContent ??
    undefined
  );
}

/**
 * 建一份 CSS fixture 目录（每条用例一份，用完删）。
 * @returns 目录路径（canonical：rolldown 报出的 id / watch 路径都是真实路径）。
 */
async function fixtureOf(): Promise<string> {
  // 取 realpath：rolldown 报出的 id / watch 路径都是真实路径（macOS 的 /var → /private/var）。
  const directory = await realpath(await mkdtemp(join(tmpdir(), "devkit-css-")));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "styles"));
  await writeFile(join(directory, "styles", "Fixture.module.css"), MODULE_CSS);
  await writeFile(join(directory, "styles", "global.css"), GLOBAL_CSS);
  await writeFile(join(directory, "styles", "inline-only.css"), INLINE_CSS);
  await writeFile(join(directory, "styles", "Whale.module.css"), WHALE_CSS);
  await writeFile(join(directory, "styles", "big.png"), Buffer.alloc(5000, 7));
  await writeFile(join(directory, "entry.ts"), FIXTURE_ENTRY);
  return directory;
}

/**
 * 打包 fixture 入口（每条用例一份产物）。
 * @param directory - fixture 目录。
 * @returns 打包出来的 CJS 文本。
 */
async function codeOf(directory: string): Promise<string> {
  return await bundleClientFactory({ name: PLUGIN_ID, entry: join(directory, "entry.ts") });
}

describe("client bundle CSS", () => {
  describe("bundleClientFactory", () => {
    test("inlines CSS Modules as a hashed class map plus an injected style tag", async () => {
      const directory = await fixtureOf();
      const code = await codeOf(directory);
      const classes = stringRecordOf(propertyOf(runFactory(code), "classes"));
      // `[hash]_[local]`：同一个样式表的每个 local 共享同一段 hash，local 名作为后缀。
      expect(classes["root"]).toMatch(/^[A-Za-z0-9_-]+_root$/);
      expect(classes["title"]).toBe(classes["root"]?.replace(/_root$/, "_title"));
      const injected = injectedCss("Fixture.module.css");
      expect(injected).toContain(`.${classes["root"]}{color:red}`);
      expect(injected).toContain(`.${classes["title"]}{font-weight:700}`);
    });

    test("injects a CSS Modules stylesheet only once across factory runs", async () => {
      const directory = await fixtureOf();
      const code = await codeOf(directory);

      runFactory(code);
      runFactory(code);
      expect(
        document.querySelectorAll('style[data-plugin-css$="/Fixture.module.css"]'),
      ).toHaveLength(1);
    });

    test("inlines a global stylesheet into a style tag with no class map", async () => {
      const directory = await fixtureOf();
      const code = await codeOf(directory);

      runFactory(code);
      expect(injectedCss("global.css")).toBe("body{margin:0}");
    });

    test("`@supports` 里的大图落成资产，产物引用文件名而不是 emitFile 的引用 id", async () => {
      const directory = await fixtureOf();

      await writeFile(join(directory, "whale-entry.ts"), 'import "./styles/Whale.module.css";\n');
      const thresholdCode = await bundleClientFactory({
        name: PLUGIN_ID,
        entry: join(directory, "whale-entry.ts"),
        assets: "threshold",
        assetUrl: (file) => `/@client-modules/demo@1.0.0/${file}`,
      });

      // 资产文件名（`assets/big-<hash>.png`）。`emitFile` 的返回值是 rollup 的**引用 id**
      // （形如 `VRAku6fjghkApIISiBWPzg`）——拿它当 URL 就是"资产在盘上、页面却不显示"。占位也必须被换掉。
      expect(thresholdCode).toMatch(
        /\/@client-modules\/demo@1\.0\.0\/assets\/big-[A-Za-z0-9_-]+\.png/,
      );
      expect(thresholdCode).not.toContain("__DSH_ASSET_");
    });

    test("exports the compiled text of a `?inline` stylesheet and injects nothing", async () => {
      const directory = await fixtureOf();
      const code = await codeOf(directory);

      const exports = runFactory(code);
      expect(exports["inlined"]).toBe(":root{--gap:4px}");
      expect(injectedCss("inline-only.css")).toBeUndefined();
    });

    test("leaves no stylesheet import in the artifact", async () => {
      const directory = await fixtureOf();
      const code = await codeOf(directory);

      expect(styleImports(code)).toEqual([]);
      expect(code).not.toContain("inline-only.css?inline");
    });
  });

  describe("watch graph", () => {
    test("registers every stylesheet the plugin loads", async () => {
      const directory = await fixtureOf();
      const build = await rolldown({
        input: join(directory, "entry.ts"),
        platform: "node",
        plugins: cssInlinePlugins({ name: PLUGIN_ID }),
      });
      try {
        await build.generate({ format: "cjs", codeSplitting: false });
        expect(await build.watchFiles).toEqual(
          expect.arrayContaining([
            join(directory, "styles", "Fixture.module.css"),
            join(directory, "styles", "global.css"),
            join(directory, "styles", "inline-only.css"),
          ]),
        );
      } finally {
        await build.close();
      }
    });
  });

  // 构建时的 host 面解析也必须认得样式 import：ui 面是纯 ESM，CSS 内联后才是可执行模块。
  describe("cssInlinePlugins", () => {
    test("hands the build a working CSS inliner", async () => {
      const directory = await fixtureOf();
      await writeFile(
        join(directory, "package.json"),
        JSON.stringify({ name: PLUGIN_ID, private: true, type: "module" }),
      );
      await mkdir(join(directory, "src", "client"), { recursive: true });
      await writeFile(
        join(directory, "src", "client", "index.ts"),
        'import classes from "../../styles/Fixture.module.css";\nexport { classes };\n',
      );
      // 入口给**绝对路径**：解析基准是入口自己所在的位置，不是进程 cwd。
      // 这里原来靠 `process.chdir(directory)` 表达「相对哪儿解析」——那既是拿全局状态说一件局部的事
      // （同进程并行的用例会被波及），也在 worker 池下直接不可用（`process.chdir() is not supported in workers`）。
      const build = await rolldown({
        input: join(directory, "src", "client", "index.ts"),
        platform: "node",
        plugins: [cssInlinePlugins({ name: PLUGIN_ID, assets: "inline" })],
      });
      try {
        const { output } = await build.generate({ format: "cjs", codeSplitting: false });
        const chunk = output.find((item) => item.type === "chunk");
        if (chunk === undefined || chunk.type !== "chunk") throw new Error("no client chunk");
        expect(styleImports(chunk.code)).toEqual([]);
        expect(chunk.code).toContain(`data-plugin-css=\\"${PLUGIN_ID}/Fixture.module.css\\"`);
        expect(chunk.code).toMatch(/"[A-Za-z0-9_-]+_root"/);
      } finally {
        await build.close();
      }
    });
  });
});
