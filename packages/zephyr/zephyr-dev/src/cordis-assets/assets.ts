// 客户端产物的资产处理：扩展名 → mime、`?raw` 内联、资产按策略内联成 `data:` 或落成独立文件。
//
// home 在这里的理由同 `./styles.ts`（同一个包的两半）：**运行期**（现场打包给浏览器）与**构建期**（tsdown 插件）共用一份，
// 否则两条链对"资产内联还是落文件"会各说各话。
import { readFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { basename } from "node:path";
import type { Plugin } from "rolldown";
import { INLINE_LIMIT, resolveFileSpecifier, type CssAssetPolicy } from "./styles.ts";
import { nodeStubPathOf } from "../internal/package-root.ts";

// 资产内联：现场打包的产物是自包含单文件，图片与字体不能留在外部——上游 client 产物同样是
// `data:<mime>;base64,…` 字符串（如 `ui-settings-account` 的 onboarding svg）。rolldown 默认把未知
// 扩展名当 JS 解析，所以必须显式 load，否则 client 源码里的 `import x from './x.svg'` 会变成 PARSE_ERROR。
/** 扩展名 → mime：资产内联（`data:`）与独立文件的响应头都用这一份。 */
export const ASSET_MIME: Record<string, string> = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  eot: "application/vnd.ms-fontobject",
};

// `?raw` 内联：源码把 worker 之类的内容当字符串内联（`import source from './worker.ts?raw'`）。
// query 必须在 `pre` 拿（默认顺序的钩子会先剥离它），所以走虚拟 id。
const RAW_PREFIX = "\0dsh-client-raw:";
const RAW_SUFFIX = ".mjs";

// 资产（图片 / 字体）也走虚拟 id：**必须在 `pre` 抢下来**——vite 自己的资产插件在**库模式**下强制把
// 所有资产内联（产物要自包含），几 MB 的 PNG 会变成 base64 塞进 JS；而这份插件的策略（`assets`）要能说话。
const ASSET_PREFIX = "\0dsh-client-asset:";

// node 内置的浏览器替身：第三方向浏览器产物里带 `require("util")` 这类调用时，模块表与平台种子词都答不上来，
// 整行会在 boot 期失败。上游对 `node:module` 是同一手法（`apps/web/src/node-module-stub.ts`）；这里统一成
// 一个空 CJS 模块——不执行到的分支无害，真执行到会抛（浏览器里本就没有这些能力）。
/**
 * node 内置的浏览器替身：**指向那份真实文件**（`src/node-stub/node-stub.cjs`），不再用"虚拟空模块"。
 *
 * 差别是语义：空模块只有 `module.exports = {}`，而源码里是 `import { Readable } from "node:stream"` 这种
 * **具名**引用——build 出来 `Readable` 会是 `undefined`，跑到就炸；dev 那条链由 alias 指向真实的
 * `node-stub`，所以只有打包形态会坏。两份形态指同一份语义，才谈得上"行为一致"。
 */
// 惰性算：模块加载期算等于要求 `import.meta.url` 一定是 `file:` 协议，而这条链的模块在测试运行器里
// （vitest 的转换管线）未必是——用不到替身时不该为它付这个约束。
let nodeBuiltinStub: string | undefined;
function nodeBuiltinStubPath(): string {
  nodeBuiltinStub ??= nodeStubPathOf();
  return nodeBuiltinStub;
}
/**
 * 名单本体：`NODE_BUILTIN` 与"外置豁免"两处正则都从它拼。
 *
 * **取自 node 自己的 `builtinModules`**，不手抄：手抄的那份漏了 `tls` 之类，于是它们被当成包去解析、
 * 构建失败（`[UNRESOLVED_ENTRY] Cannot resolve entry module tls`），而 dev 因为走的是另一条解析路
 * （vite dev server 的 alias）反而看不出来。名单只有一份、且由运行时给出，才谈得上"行为一致"。
 */
export const NODE_BUILTIN_NAMES = [...builtinModules, "node:test", "node:sea"]
  .map((name) => name.replace(/^node:/u, ""))
  .filter((name, index, all) => all.indexOf(name) === index)
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
  .sort()
  .join("|");

/**
 * 匹配 node 内置，**含子路径与 `node:` 前缀**：`fs/promises`、`node:fs/promises`、`node:stream/web` 都算。
 * 只写 `$` 结尾会让带子路径的那些漏过去——它们接着被当成包去解析，报的是"构建失败/解析不到入口"。
 */
export const NODE_BUILTIN = new RegExp(`^(?:node:)?(?:${NODE_BUILTIN_NAMES})(?:/.*)?$`, "u");

// 资产与 `?raw` 内联插件：client 半（现场打包）与 web 前端（现场编译）两条链共用。
//
// `assets` 是**资产策略**（与样式侧同一个类型）：`inline`（默认）把所有资产写成 `data:` URL——现场打包的
// 产物是自包含单文件，没有放资产的位置；`threshold` 让**大**资产产出独立文件、模块里只留它的 URL
// （联邦预打包的产物是我们自己落盘、自己服务的，几 MB 的 base64 塞进 JS 只会让每个页面白背一遍）。
export function clientAssetPlugin(
  options: { assets?: CssAssetPolicy; nodeStub?: string } = {},
): Plugin {
  const policy = options.assets ?? "inline";
  return {
    name: "dsh-client-asset",
    resolveId: {
      order: "pre",
      handler(source: string, importer: string | undefined) {
        // `node:*` 的替身由调用方给：`resolveId` 是 `order: "pre"`，它会**抢在**打包侧的 alias 之前命中，
        // 所以这里拿不到调用方的路径就会用下面那个默认值（指向本包内并不存在的位置）。
        if (NODE_BUILTIN.test(source)) return options.nodeStub ?? nodeBuiltinStubPath();
        if (source.endsWith("?raw"))
          return `${RAW_PREFIX}${resolveFileSpecifier(source.slice(0, -4), importer)}${RAW_SUFFIX}`;
        const file = source.split("?", 1)[0] ?? "";
        if (mimeOf(file) !== undefined)
          return `${ASSET_PREFIX}${resolveFileSpecifier(file, importer)}`;
        return null;
      },
    },
    async load(id: string) {
      if (id.startsWith(RAW_PREFIX)) {
        const file = id.slice(RAW_PREFIX.length, -RAW_SUFFIX.length);
        this.addWatchFile(file);
        return `export default ${JSON.stringify(await readFile(file, "utf8"))};`;
      }
      // 不是资产模块：显式回 `undefined`（`load` 的另一支回字符串，返回值口径要一致）。
      if (!id.startsWith(ASSET_PREFIX)) return undefined;
      const file = id.slice(ASSET_PREFIX.length);
      this.addWatchFile(file);
      const mime = mimeOf(file) ?? "application/octet-stream";
      const data = await readFile(file);
      if (policy === "threshold" && data.byteLength >= INLINE_LIMIT) {
        // 大资产落成独立文件，模块里只留取它的 URL（`import.meta.ROLLUP_FILE_URL_*` 由 rolldown 替换成
        // 最终 URL，前缀跟着构建的 `base` 走——联邦链把它设成该包的地址前缀）。
        const referenceId = this.emitFile({
          type: "asset",
          name: basename(file),
          source: data,
          originalFileName: file,
        });
        return `export default import.meta.ROLLUP_FILE_URL_${referenceId};`;
      }
      return `export default "data:${mime};base64,${data.toString("base64")}";`;
    },
  };
}

/** 路径 → 资产 mime（不在表里就不是资产，交给别的插件）。 */
function mimeOf(file: string): string | undefined {
  return ASSET_MIME[file.slice(file.lastIndexOf(".") + 1).toLowerCase()];
}
