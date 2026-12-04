/**
 * 客户端资源的**联邦式**产出：一个包一份产物，三方的与我们的**没有本质区别**。
 *
 * vite 8 底下就是 rolldown，转换规则、插件钩子、CSS 与资产的处理都在同一套配置里——所以这里复用
 * dev 那份配置（`cssInlinePlugins` / `clientAssetPlugin` / alias / define），只把它跑在 build 模式上：
 * **一次构建、产物按出口分开**（多 entry + 共享 chunk）、落盘缓存、按输入指纹失效。
 *
 * 差别只在"入口从哪儿来"：我们的包按 `exports` 找它的 client 半，三方按 node 的解析找它的入口。
 * 两者产出的地址同构（`@client-modules/<pkg>@<version>/<file>`），所以运行时按 URL 取即可。
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { findPackageJSON } from "node:module";
import { dirname, extname, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { clientAssetPlugin, NODE_BUILTIN } from "../cordis-assets/assets.ts";
import { cssInlinePlugins } from "../cordis-assets/styles.ts";
import { rolldown, type Plugin } from "rolldown";
// **builtin 插件必须来自正在用的那个 bundler 的拷贝**（`rolldown/plugins`），不能从 `vite` 转手：
// builtin 绑在它自己那份原生实例上，跨拷贝组合**静默不生效**（不报错、不警告），症状是外置名单整个失效、
// 全部依赖被内联进引用方的产物。实测：`vite@8.3.8` 内嵌 `rolldown@1.2.19`、根是 `1.3.3` 时，
// 从 vite 取的插件对象交给根 bundler 就是一次空转（`bundle.spec.isolate.ts` 抓的正是这个）。
import { esmExternalRequirePlugin } from "rolldown/plugins";
import type { PluginOption } from "vite";
import {
  encodePackageName,
  entryFileNameOf,
  exportTargetOf,
  fileInPackage,
  packageNameOf,
} from "../internal/resolve.ts";
import {
  isRecord,
  jsonFileOf,
  propertyOf,
  recordOf,
  stringOf,
} from "../shape.ts";

/**
 * 缓存清单里的 `resolved`：三项字符串的元组数组（不是就给空数组）。
 * @param value - 读到的值。
 * @returns 元组数组。
 */
function resolvedEntriesOf(value: unknown): Array<[string, string, string]> {
  if (!Array.isArray(value)) return [];
  return value.filter(isResolvedEntry);
}

/**
 * 判据：某一项是不是 `[name, version, root]`。
 * @param value - 数组的一项。
 * @returns 是不是三项字符串元组。
 */
function isResolvedEntry(value: unknown): value is [string, string, string] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((item: unknown) => typeof item === "string")
  );
}
/**
 * 一张「字符串 → 字符串」表；不是表的给空表，值不是字符串的键丢掉。
 * @param value - 读到的值。
 * @returns 表。
 */
function stringRecordOf(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

/**
 * 一张表成员；不是表就给空表（`package.json` 的 `dependencies` 这类可以缺）。
 * @param value - 读到的值。
 * @returns 表。
 */
function recordOrEmpty(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}
/**
 * 一个包**能按 exports 解析到入口**的说明符（外置名单就是它）。
 *
 * 外置意味着「浏览器会按这条地址再取一次」——取不到的东西不该变成地址。三条判据缺一不可：
 * - 说明符必须是清单里的**出口**（`exports` 的键；`module` / `main` 只覆盖包根）；
 * - 那个出口要**解析得到入口文件**（{@link browserEntryOf} 的存在性校验）；
 * - 通配出口（`./src/*`）没有可枚举的实例，只能按模式放行，具体文件交给解析器。
 *
 * 反过来说，`包名 + 源码路径`（`pkg/src/x.ts`、清单里没有这个出口）**不外置**：它该内联进引用方
 * 的产物里，而不是变成一条构建期看不见的 404。
 * @param name - 包名。
 * @param root - 这份副本的包根。
 * @returns 精确说明符与通配模式（喂给外置插件）。
 */
async function externalizableSpecifiersOf(
  name: string,
  root: string,
): Promise<Array<string | RegExp>> {
  const manifest = await jsonFileOf(join(root, "package.json"));
  const table = propertyOf(manifest, "exports");
  // `exports` 的三种形状：以 `.` 开头的键映射、条件对象本身（即根出口）、没有 `exports`（老包，按 `module`/`main`）。
  const isSubpathMap =
    table !== undefined &&
    table !== null &&
    typeof table === "object" &&
    Object.keys(table).some((key) => key === "." || key.startsWith("./"));
  const out: Array<string | RegExp> = [];
  if (!isSubpathMap) {
    if ((await browserEntryOf(root)) !== undefined) out.push(name);
    // **没有 `exports` 表的老包**：Node 的解析对任意子路径都成立（`@xterm/xterm/css/xterm.css`），
    // 而清单没给出可枚举的键。样式子路径按模式放行——它们本来就各是一条产物（`<pkg>@<ver>/<subpath>.js`），
    // 不放行就会退化成"内联进引用方"，那条产物变成死产物。脚本子路径不放行：清单里没有它，放行等于凭空造地址。
    out.push(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}/.+\\.css$`, "u"));
    return out;
  }
  for (const key of Object.keys(recordOf(table, "package.json 的 exports"))) {
    // 清单本身不是浏览器产物：`pkg/package.json` 变成一个地址只会多一条取不到的文件。
    if (key === "./package.json") continue;
    if (key === ".") {
      if ((await browserEntryOf(root)) !== undefined) out.push(name);
      continue;
    }
    if (!key.startsWith("./")) continue;
    const subpath = key.slice(2);
    if (subpath.includes("*")) {
      const source = `${name}/${subpath}`
        .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
        .replaceAll("\\*", ".*");
      out.push(new RegExp(`^${source}$`, "u"));
      continue;
    }
    if ((await browserEntryOf(root, subpath)) !== undefined) out.push(`${name}/${subpath}`);
  }
  return out;
}

/** 统一前缀：三方与我们的包共用同一个命名空间。 */
/** 联邦前缀：与 `hmr-path.ts` 的 `FEDERATION_PREFIX` 同一份（导出给纯函数用）。 */
import { FEDERATION_PREFIX } from "../internal/hmr-path.ts";
import { federationTsconfigPath } from "../internal/package-root.ts";

export const CLIENT_MODULES_PREFIX = FEDERATION_PREFIX;

/**
 * 联邦缓存的**命名空间**（`<AppEnv.cacheDir>/client-modules`）：预编译产物与清单都落在这里，
 * 缓存根下不再直接散落 `<pkg>@<ver>` 目录。
 */
export const CLIENT_MODULES_CACHE_NAMESPACE = "client-modules";

/**
 * 客户端资源链的**解析约定**（dev 的 vite server 与联邦构建各持一份，规则相同）。
 *
 * - `@/…` = 仓库根的文件（源码里引用仓库内文件都用这个前缀，不写死绝对路径）；
 * - `node:*` = 求值安全的空替身文件。**整串匹配**：`find: /^node:/` 是前缀替换，会把 `node:fs/promises`
 *   拼成 `<替身路径>fs/promises`（构建期报 UNLOADABLE_DEPENDENCY）。
 *
 * 替身的**形态**两条链不同（dev 是 ESM、构建要 CJS，见 `src/node-stub/` 里各自的说明），
 * 所以由调用方给路径。
 */
export function clientModulesAlias(options: {
  repoRoot: string;
  nodeStub: string;
}): { find: RegExp; replacement: string }[] {
  return [
    { find: /^@\//u, replacement: `${options.repoRoot}/` },
    // **裸名的内置也要接管**：产物里出现的是 `require("zlib")`、`import { Readable } from "stream"`
    // 这类写法（没有 `node:` 前缀），只匹配前缀会让它们漏到浏览器里当包解析——那边报的是一串
    // `@client-modules/zlib@0.0.0/index.js` 404。名单与联邦构建用的是同一份。
    { find: NODE_BUILTIN, replacement: options.nodeStub },
  ];
}

/**
 * 构建器版本：**改了就 bump**。
 *
 * 缓存指纹算的是输入源码，而产物的形态还取决于这里的解析/改写规则（联邦地址怎么归一等）——
 * 规则变了、源码没变时，旧产物必须作废，否则会继续复用带着老 URL 的字节。
 */
/** 构建器**规则**版本：改解析 / 改写规则就 bump（见 {@link BUNDLER_REV}）。 */
const BUNDLER_RULES = "31";

/**
 * 地址里的 `?v=`（与 vite 同一个写法）：构建器**规则指纹**（`BUNDLER_RULES` 的哈希，形如 vite 的 `?v=`）。
 *
 * 它只随"这条链的规则"变化——一次会话内所有地址一致（同一个包只有一个 URL，多一个 URL 就多一份模块
 * 实例）。内容变了**不换 URL**，靠 `cache-control: no-cache` + `ETag` 协商（vite dev 对它自己的模块
 * 也是这套）。
 */
export const BUNDLER_REV: string = createHash("sha1")
  .update(`client-modules:rules:${BUNDLER_RULES}`)
  .digest("hex")
  .slice(0, 8);

/** 包 → 它在浏览器里的地址（联邦式）。 */
export function depsUrlOf(specifier: string, version: string, file = "index.js"): string {
  // 归一到**包名**：说明符可能带子路径（`@deepseek-ai/dsh-x/client`、`react/jsx-dev-runtime`）。
  const name = packageNameOf(specifier) || specifier;
  return `${CLIENT_MODULES_PREFIX}/${encodePackageName(name)}@${version}/${file}`;
}

/** 一次产出的输入。 */
export interface BundleOptions {
  /** 诊断输出（`[bundle-*]`）：由调用方接到自己的 logger（cordis 的 `ctx.logger`）；不注入即静默。 */
  readonly log?: (message: string) => void;
  /**
   * 外置解析的回调：每解析到一个外部依赖就报一次它的包根。
   *
   * 路由侧要拿它来回答"产物里这条联邦地址指向哪个包"——pnpm 严格布局下传递依赖只有从引用方解析得到，
   * 而浏览器取产物时已经没有引用方了。
   */
  readonly onResolved?: (name: string, version: string, root: string) => void;
  /** 缓存根：由调用方给（通常是 `AppEnv.cacheDirOf(CLIENT_MODULES_CACHE_NAMESPACE)`）。 */
  cacheRoot: string;
  /** 仓库根（vite 的 root）。 */
  repoRoot: string;
  /** 与 dev 共用的解析配置（alias）。 */
  alias: readonly { find: RegExp | string; replacement: string }[];
  /**
   * `node:*` 的浏览器替身（CJS 形态）。
   *
   * 必须单独给：`clientAssetPlugin` 的 `resolveId` 是 `order: "pre"`，它比 `alias` 先命中，
   * 只写进 alias 的话插件仍会用自己那个默认路径。
   */
  nodeStub: string;
  /** 包名。 */
  name: string;
  /** 包版本（进缓存键与地址）。 */
  version: string;
  /** 入口名 → 源码文件（我们的包：出口名；三方：`index`）。 */
  input: Record<string, string>;
  /** 指纹的输入文件集（我们的包给 `src`；三方给它的入口）。 */
  watch: readonly string[];
  /**
   * **本包**的清单（`package.json` 的绝对路径）。
   *
   * 外置说明符要写成带版本的联邦地址，而版本必须**从引它的那个包**解析——不同包的依赖树不同（peer 分叉时
   * 同一个名字可以是不同版本），全局一张表必然猜错。回调是同步的，所以先对这个包的依赖面预建一张小表。
   */
  manifestOf?: string;
  /**
   * **应用**清单（`<workspace>/package.json`）：它的 dependencies 也进 external 表。
   *
   * 被预编译包自己没声明 `react-dom` 这类 peer 时，产物会整包内联它、连带内联它自己的 react——
   * 页面里就有多份运行时（`ReactCurrentDispatcher` 多处出现）。
   */
  appManifest?: string;
  /** **行**的包名集合（loader 给的 `dsh.client` + client 半）：决定包级引用的出口名。 */
  clientRows?: ReadonlySet<string>;
  /** 编译设置（rolldown 的 `tsconfig`）：解析根那份 tsconfig 的路径；缺省时交给 rolldown 就近找。 */
  tsconfig?: string;
  /**
   * 包名 → 外置它时该指的**出口**（`client` / `index`）。
   *
   * `client` 不是什么特殊身份，就是清单里的一个普通 export：有 `./client` 的包外置成 `client.js`，
   * 没有的就是 `index.js`（= 根出口）。表是预建的，因为 `paths` 回调必须同步。
   */
}

/** 产物：文件相对路径。 */
export interface Bundled {
  /** 输入指纹。 */
  rev: string;
  /** 出口名 → 相对缓存根的路径。 */
  files: Map<string, string>;
}

/** 缓存目录名（也是产物目录的键）：`<pkg>@<version>`，scope 的 `/` 转义成 `+`。 */
export function cacheKeyOf(name: string, version: string): string {
  return `${encodePackageName(name)}@${version}`;
}

/**
 * 目录/文件的内容指纹（名字 + 内容）。
 *
 * 先按**元信息**（名字 + 大小 + mtime）攒一个快速戳：戳没变就直接复用上次的指纹——否则每次请求都要把
 * 每个包的源码**读一遍**（几百个包 × 每个包几十个文件），首屏全耗在算指纹上。
 */
const fingerprints = new Map<string, { stamp: string; rev: string }>();

/**
 * 一个包当前的**内容指纹**（`BUNDLER_REV:源码指纹`）。
 *
 * 缓存是否新鲜**只认这一个串**：路由侧的"缓存快路径"与构建侧的"命中判断"必须用同一份，
 * 否则同版本（workspace 包版本是固定的 `0.0.1`）改了源码还会继续复用旧产物。
 * @param watch - 指纹的输入文件集（见 `watchOf`）。
 * @returns 指纹串。
 */
export async function contentRev(watch: readonly string[]): Promise<string> {
  return `${BUNDLER_REV}:${await fingerprint(watch)}`;
}

async function fingerprint(paths: readonly string[]): Promise<string> {
  const key = paths.join("|");
  const stampHash = createHash("sha1");
  const collect = async (path: string): Promise<void> => {
    const info = await stat(path).catch(() => undefined);
    if (info === undefined) return;
    if (!info.isDirectory()) {
      stampHash.update(
        `${relative(paths[0] ?? path, path)
          .split(sep)
          .join("/")}:${String(info.size)}:${String(info.mtimeMs)}`,
      );
      return;
    }
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    for (const entry of [...entries].sort((left, right) => left.name.localeCompare(right.name))) {
      await collect(join(path, entry.name));
    }
  };
  for (const path of paths) await collect(path);
  const stamp = stampHash.digest("hex");
  const cached = fingerprints.get(key);
  if (cached?.stamp === stamp) return cached.rev;

  const hash = createHash("sha1");
  const walk = async (path: string): Promise<void> => {
    const info = await stat(path).catch(() => undefined);
    if (info === undefined) return;
    if (!info.isDirectory()) {
      hash.update(
        `${relative(paths[0] ?? path, path)
          .split(sep)
          .join("/")}:${String(info.size)}`,
      );
      hash.update(await readFile(path));
      return;
    }
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    for (const entry of [...entries].sort((left, right) => left.name.localeCompare(right.name))) {
      await walk(join(path, entry.name));
    }
  };
  for (const path of paths) await walk(path);
  const rev = hash.digest("hex").slice(0, 16);
  fingerprints.set(key, { stamp, rev });
  return rev;
}

/**
 * 说明符 → 联邦地址（同步：`paths` 回调与 vite 的 `resolveId` 都要求同步可答）。
 *
 * 两端共用这一份：产物里外置的 `import` / `require`，与 dev 侧源码里的裸说明符——同一条链、同一种地址。
 *
 * `?v=` 是**构建世代**（{@link BUNDLER_REV}，与 vite 同名的 query 参数）：所有地址一次会话内稳定一致——同一个包**只有一个 URL**
 * （多一个 URL 就多一份模块实例）。内容变了**不换 URL**，靠 `cache-control: no-cache` + `ETag` 协商
 * ——vite dev 对它自己的模块也是这套。
 */
/**
 * **本包视角**的可外置包与版本：从引它的那个包的清单出发，用 `findPackageJSON` 按 node 的解析找。
 *
 * 两点都要紧：
 * - **按包解析**：不同包的依赖树不同（peer 分叉时同一个名字可以是不同版本），全局一张表必然猜错；
 * - **不碰布局**：`node:module` 的解析对 hoisted / `.pnpm` / 实体目录一视同仁——我们不该知道 pnpm 把包放哪儿。
 *
 * 候选是"这个包声明的依赖"（`dependencies` + `peerDependencies`）：声明过、又能解析到，才谈得上外置；
 * 解析不到的（可选依赖、纯 host 包）不列，产物里内联或由上层如实报错。
 *
 * @param manifestPath - 本包清单的绝对路径。
 * @returns 包名 → 版本（供 {@link urlOf} 写地址）。
 */
/** 本包视角版本表的缓存：**键是"包 + 版本"**（与产物缓存目录 `cacheKeyOf` 同一形态）——同一个包的同一个版本只解析一次。 */
const resolvableCache = new Map<
  string,
  Promise<{ versions: Map<string, string>; resolved: Array<[string, string, string]> }>
>();

/**
 * 带缓存的前者：按"包 + 版本"复用解析结果。
 *
 * @param key - `cacheKeyOf(name, version)`（与产物目录名同一串）。
 * @param manifestPath - 本包清单的绝对路径。
 * @returns 包名 → 版本。
 */
/**
 * 页面图根会用到的**共享运行时**清单（react / react-dom / zephyr / tanstack）。
 *
 * 不硬编码"某个包必须 external"，而是**按图根解析**：能解析到它的 `package.json` 才算数，
 * 这样应用换版本/没装某库时不会凭空造出一条外置。
 * @param appManifest - 应用清单的绝对路径。
 * @returns 清单路径数组（解析不到的跳过）。
 */
export function sharedRuntimeManifests(appManifest: string | undefined): string[] {
  if (appManifest === undefined) return [];
  const requireOf = createRequire(appManifest);
  const names = ["react", "react-dom", "@morlay/zephyr", "@morlay/zephyr-app"];
  const out: string[] = [];
  for (const name of names) {
    try {
      out.push(requireOf.resolve(`${name}/package.json`));
    } catch {
      // 没装或没导出 package.json：跳过。
    }
  }
  return out;
}

export async function resolvableVersionsFor(
  key: string,
  manifestPath: string | undefined,
  onResolved?: (name: string, version: string, root: string) => void,
  /** 额外参与 external 表的清单（应用清单 + 共享运行时）：同名先者胜。 */
  sharedManifests: readonly string[] = [],
): Promise<Map<string, string>> {
  // **缓存键必须含清单路径**：同一个"包 + 版本"会被不同清单各解析一次
  // （应用视角 vs 包自身视角），只按 `key` 缓存会把先建的那张表复用给后者——
  // 外置名单于是缺项，依赖被内联（`@morlay/zephyr` 在 `zephyr-app/client.js` 里出现第二份）。
  const memoKey = `${key}::${manifestPath ?? ""}::${sharedManifests.join(",")}`;
  const cached = resolvableCache.get(memoKey);
  if (cached !== undefined) {
    const hit = await cached;
    if (onResolved !== undefined) {
      for (const [name, version, root] of hit.resolved) onResolved(name, version, root);
    }
    return hit.versions;
  }
  const computed = (async () => {
    const resolved: Array<[string, string, string]> = [];
    const versions = await resolvableVersionsOf(manifestPath, (name, version, root) => {
      resolved.push([name, version, root]);
      onResolved?.(name, version, root);
    });
    // 应用清单 + 共享运行时的依赖也进 external 表（先者胜）：被预编译包自己没声明
    // `react-dom` 这类 peer 时，产物会整包内联它、再内联它自己的 react——页面里就有多份运行时。
    for (const shared of sharedManifests) {
      // **共享运行时自身也要进表**：只并它的 dependencies 不够——`react-dom` 从来没被别的包声明过
      // （它只在应用的 devDependencies 里），于是"并进来的依赖"里没有它自己，产物照样整包内联。
      const self = await jsonFileOf(shared);
      const selfName = stringOf(self, "name");
      const selfVersion = stringOf(self, "version");
      if (selfName !== undefined && selfVersion !== undefined && !versions.has(selfName)) {
        versions.set(selfName, selfVersion);
        resolved.push([selfName, selfVersion, dirname(shared)]);
        onResolved?.(selfName, selfVersion, dirname(shared));
      }
      const extra = await resolvableVersionsOf(shared, (name, version, root) => {
        resolved.push([name, version, root]);
        onResolved?.(name, version, root);
      }).catch(() => new Map<string, string>());
      for (const [name, version] of extra) {
        if (!versions.has(name)) versions.set(name, version);
      }
    }
    return { versions, resolved };
  })();
  resolvableCache.set(memoKey, computed);
  return (await computed).versions;
}

export async function resolvableVersionsOf(
  manifestPath: string | undefined,
  onResolved?: (name: string, version: string, root: string) => void,
): Promise<Map<string, string>> {
  const versions = new Map<string, string>();
  if (manifestPath === undefined) return versions;
  const here = pathToFileURL(manifestPath).href;
  const manifest = await jsonFileOf(manifestPath);
  // **可选 peer 不是候选**：它可以不被任何消费方提供（`zustand` 的 `@types/react`、`immer` 都是这种），
  // 声明它只是"你若提供我就用"。
  const peerMeta = recordOrEmpty(propertyOf(manifest, "peerDependenciesMeta"));
  const names = new Set([
    ...Object.keys(stringRecordOf(propertyOf(manifest, "dependencies"))),
    ...Object.keys(stringRecordOf(propertyOf(manifest, "peerDependencies"))).filter(
      (name) => propertyOf(peerMeta, name) === undefined || propertyOf(propertyOf(peerMeta, name), "optional") !== true,
    ),
  ]);
  for (const name of names) {
    // **解析不到的也不是候选**：它不在闭包里（声明了没装、或只在开发/构建期存在），外置它只会让产物留一条
    // 悬空的 import。判据是"声明过**且**能解析到"——解析失败在这里是**预期**结果，不是异常。
    let found: string | undefined;
    try {
      found = findPackageJSON(name, here);
    } catch {
      continue;
    }
    if (found === undefined) continue;
    const parsed = await jsonFileOf(found);
    const version = stringOf(parsed, "version");
    if (version !== undefined) {
      versions.set(name, version);
      onResolved?.(name, version, dirname(found));
    }
  }
  return versions;
}

/**
 * 会被编成 **JS 产物**的入口扩展名：源码面（`js` / `ts` 家族）与 **CSS**。
 *
 * CSS 也算：样式在这条链里被编成"注入 `<style>` 的模块"（见 `cssInlinePlugins`），产物是 JS——
 * 落在 `.css` 地址上会被按 `text/css` 服务，浏览器拒绝当模块加载。
 */
const SCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs", "jsx", "ts", "tsx", "mts", "cts", "css"]);

/**
 * **产物形态**：出口名 → 磁盘上的产物文件名（= 地址末段）。
 *
 * 一条规则两个消费者：{@link urlOf} 生成地址、`entryFileNames` 决定磁盘名——两者不同形就是一条构建期
 * 看不出来的 404（来由见 `.agents/designs/20261117-浏览器产物的模块解析与清单.md` 决定 4）。
 *
 * | 入口形态 | 产物 |
 * | --- | --- |
 * | JS / TS 源码、CSS（注入样式表的 JS 模块） | `<出口名>.js` |
 * | 资产（图片 / 字体这些原字节复制的文件） | 原样（扩展名不换） |
 * @param exportName - 出口名（`index` / `vanilla` / `client/base.css` / `assets/logo.png`）。
 * @returns 产物文件名。
 */
export function productFileNameOf(exportName: string): string {
  const extension = extname(exportName).toLowerCase().replace(/^\./u, "");
  return extension === "" || SCRIPT_EXTENSIONS.has(extension)
    ? entryFileNameOf(exportName)
    : exportName;
}

export function urlOf(
  specifier: string,
  tables: { versions?: ReadonlyMap<string, string>; clientRows?: ReadonlySet<string> },
): string {
  const bare = packageNameOf(specifier) || specifier;
  const version = tables.versions?.get(bare) ?? "0.0.0";
  // **子路径引用**（`pkg/sub`，如 rolldown 注入的 `@oxc-project/runtime/helpers/decorate`、三方的
  // `katex/dist/katex.min.css`）保留子路径——也**不要**自作主张加 `.js`（子路径本身可能带扩展名：`.css`）。
  //
  // **包级引用**的出口按"它是不是行"分（`dsh.client` + client 半，由 loader 给）：
  // - **行** → `client.js`：行的客户端产物就是它的 client 半。以前这里向一张"包名 → client/index"的表要
  //   出口名，那张表是按 `exports` 里有没有 `./client` 猜的——于是没有该键的行（`@deepseek-ai/dsh-api-*`）
  //   被打成 `index.js`（宿主半）。
  // - **普通 npm 包**（三方、被依赖的）→ `index.js`：出口按 npm 语义（包的根出口）。
  // **产物形态只由出口名定**（{@link productFileNameOf}），这里不另立一套扩展名规则——
  // 地址末段 = 磁盘上的产物文件名，两者同形才不会 404（`client/resources.ts` →
  // `client/resources.ts.js`，`assets/logo.png` 原样）。
  const subpath = specifier === bare ? "" : specifier.slice(bare.length + 1);
  const file = productFileNameOf(
    subpath !== "" ? subpath : tables.clientRows?.has(bare) === true ? "client-module" : "index",
  );
  return depsUrlOf(specifier, version, `${file}?v=${BUNDLER_REV}`);
}

/**
 * 依赖里的 `process.env`。
 *
 * 顶层的 `define` 只作用于我们的源码面：`node_modules` 里的包直接进产物，而 `immer@10` 的
 * `dist/immer.mjs` 在模块顶层就读 `process.env.NODE_ENV`——浏览器里没有 `process`，一个
 * `process is not defined` 会把整份产物带下去。
 *
 * **只替换 `process.env` 系列**：裸的 `process` 不能碰——它可能只是个普通标识符（`zod` 里就有一个叫
 * `process` 的函数，替换掉直接把源码变成语法错误）。
 */
function browserProcessPlugin(): PluginOption {
  const replace = (code: string): string =>
    code
      .replaceAll(/\bprocess\.env\.NODE_ENV\b/gu, JSON.stringify("development"))
      .replaceAll(/\bprocess\.env\b/gu, "({ env: {} })");
  return {
    name: "dsh-browser-process",
    enforce: "pre",
    transform(code: string) {
      if (!code.includes("process.env")) return null;
      return { code: replace(code), map: null };
    },
  };
}

/**
 * `export const <名>` 用不了的键：JS 的保留字（`zod@4` 的 CJS 面有 `function` / `void` / `null`
 * 这些键，原样拼出去就是 `SyntaxError`）。
 */
const RESERVED_EXPORT_NAMES = new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "eval",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

/** ESM 的顶层语法节点：`import` / `export` 声明。 */
const ESM_STATEMENT_TYPES = new Set([
  "ImportDeclaration",
  "ExportNamedDeclaration",
  "ExportDefaultDeclaration",
  "ExportAllDeclaration",
]);

/**
 * `.js` 且没有 `type` 时，按 **Node 的语法检测**判：有 ESM 语法（顶层 `import`/`export`）就是 ESM，
 * 否则 CJS（Node 23+ 默认开启 `--experimental-detect-module`）。
 *
 * 用 rolldown 自带的解析器（`rolldown/parseAst`），不自己写词法扫描。
 * @param entry - `.js` 入口的绝对路径。
 * @returns 是否含 ESM 语法。
 */
async function hasModuleSyntax(entry: string): Promise<boolean> {
  try {
    const [{ parseAst }, source] = await Promise.all([
      import("rolldown/parseAst"),
      readFile(entry, "utf8"),
    ]);
    // `parseAst` 的声明就是 oxc 的 `Program`（`body` 的每一项都有 `type`）：不需要再断言形状。
    const program = parseAst(source, null, entry);
    return program.body.some((node) => ESM_STATEMENT_TYPES.has(node.type));
  } catch {
    // 解析不了（CJS 专有语法在 module 模式下报错等）：按 CJS 走，求值失败时保持原样。
    return false;
  }
}

/**
 * 外置名单的成员判定（样式钩子与 `paths` 之外唯一的一处读者）。
 *
 * 名单里两种条目：精确说明符（`exports` 的键）与通配模式（`./src/*` 这类，见
 * {@link externalizableSpecifiersOf}）。判定必须两种都认——否则通配出口上的样式（`katex/dist/katex.min.css`）
 * 会被判成"不外置"，又落回内联。
 * @param specifier - 说明符（`pkg/subpath` 形态，与 `external` 同一套写法）。
 * @param external - 外置名单。
 * @returns 是否外置。
 */
function isExternalSpecifier(specifier: string, external: readonly (string | RegExp)[]): boolean {
  return external.some((entry) =>
    typeof entry === "string" ? entry === specifier : entry.test(specifier),
  );
}

/** 一个入口的模块类型。 */
export type ModuleKind = "esm" | "cjs" | "source" | "style" | "asset";

/**
 * 一个入口的模块类型：**扩展名 + 最近的 `package.json`**，不猜源码。
 *
 * | 入口 | 类型 |
 * | --- | --- |
 * | `.mjs` / `.mts` | `esm` |
 * | `.cjs` / `.cts` | `cjs` |
 * | `.js` + `type: "module"` | `esm` |
 * | 其余 `.js` | 按语法检测（Node 的 `--experimental-detect-module` 规则） |
 * | `.ts` / `.tsx` / `.jsx` | `source`（转译面，原样） |
 * | `.css` | `style` |
 * | 其他（图片 / 字体 / `.json` …） | `asset` |
 *
 * 这是 `exports` 条件（`import` / `require`）选出入口之后的**第二步**：条件决定"哪个文件"，这里决定
 * "那个文件是什么模块"。只有 `cjs` 需要导出面适配，`esm` / `source` 一律原样。
 * @param entry - 入口的绝对路径。
 * @returns 模块类型。
 */
export async function moduleKindOf(entry: string): Promise<ModuleKind> {
  const extension = extname(entry).toLowerCase();
  if (extension === ".css") return "style";
  if (extension === ".mjs" || extension === ".mts") return "esm";
  if (extension === ".cjs" || extension === ".cts") return "cjs";
  if (extension === ".ts" || extension === ".tsx" || extension === ".jsx") return "source";
  if (extension !== ".js") return "asset";
  const manifest = await jsonFileOf(await packageJsonNear(entry));
  const type = stringOf(manifest, "type");
  if (type === "module") return "esm";
  if (type === "commonjs") return "cjs";
  return (await hasModuleSyntax(entry)) ? "esm" : "cjs";
}

/**
 * rolldown 给**内联的 CJS 模块**打的那行路径注释（`// ../../packages/…/x.cjs`）。
 *
 * 判定要窄：只认「整行就一个 `//` + 相对路径 + 已知扩展名」。放宽会把源码里真的注释也删掉，
 * 而这是产物整形，不该动语义。
 */
const PATH_COMMENT = /^\/\/ (?:\.\.[/\\])+[^\n]*\.[cm]?[jt]s$/u;

/**
 * CJS 入口的**具名导出包装**（`react` / `@xterm/xterm` 这类）。
 *
 * rolldown 对 CJS 入口产物的具名导出只能靠静态分析；`module.exports = require(…)` 与 UMD 包装它都分析
 * 不出来，产物只剩 `export default …`——而浏览器侧要 `import { Fragment } from "react"`，整个 import
 * 阶段就失败。ESM 的导出必须**静态可枚举**，所以这里求值入口拿到它的键，生成一份把它们写成
 * `export const` 的包装模块，拿包装模块当入口。
 */
async function cjsShimOf(options: {
  name: string;
  exportName: string;
  entry: string;
  from: string;
  log?: (message: string) => void;
}): Promise<{ id: string; code: string } | undefined> {
  let loaded: unknown;
  try {
    loaded = createRequire(options.entry)(options.entry);
  } catch {
    return undefined;
  }
  const named = Object.keys(isRecord(loaded) ? loaded : {}).filter(
    (key) =>
      key !== "default" &&
      /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(key) &&
      !RESERVED_EXPORT_NAMES.has(key),
  );
  if (named.length === 0) return undefined;
  const id = `\0dsh-cjs-shim:${options.name}:${options.exportName}`;
  const code = [
    `import mod from ${JSON.stringify(options.from)};`,
    "const __cjs = mod ?? {};",
    "export default __cjs;",
    ...named.map((key) => `export const ${key} = __cjs[${JSON.stringify(key)}];`),
    "",
  ].join("\n");
  options.log?.(
    `[bundle-cjs] ${options.name}/${options.exportName}: 补 ${String(named.length)} 个具名导出\n`,
  );
  return { id, code };
}

/**
 * 样式里的**跨包说明符**（`@import "pkg/x.css"`）→ 那份副本的**真实文件**（交给闪电去展开）。
 *
 * 不是包引用（相对 / 绝对 / `http(s)`）或解析不到的答 `undefined`：展开那边会把它当外部引用留着，
 * 浏览器如实报错比静默吞掉好定位。
 * @param specifier - 说明符（`pkg/x.css`）。
 * @param from - 引用它的那份样式文件（解析基准：pnpm 严格布局下每个引用方看得见的副本不同）。
 * @returns 入口绝对路径；不是包引用或解析不到时 undefined。
 */
export async function resolveCssImport(
  specifier: string,
  from: string,
): Promise<string | undefined> {
  if (specifier.startsWith(".") || specifier.startsWith("/") || /^https?:/u.test(specifier))
    return undefined;
  const resolved = await dependencyEntry(from, specifier);
  return resolved?.entry;
}

/**
 * CSS 入口的包装：**样式文件不能直接当入口**——vite 的库模式固定 `cssCodeSplit: false`，遇到
 * `rolldownOptions.input` 里有 `.css` 直接报错。包一层 side-effect import，让样式插件按它一贯的方式
 * 把它编成"注入 `<style>`"的模块。
 * @param options - 出口名、CSS 入口与产物目录。
 * @returns 包装文件路径；入口不是 CSS 时 undefined。
 */
async function cssShimOf(options: {
  exportName: string;
  entry: string;
  outDir: string;
}): Promise<string | undefined> {
  if (!options.entry.endsWith(".css")) return undefined;
  const file = join(options.outDir, `${options.exportName.replaceAll("/", "+")}.css-shim.mjs`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `import ${JSON.stringify(options.entry)};\n`, "utf8");
  return file;
}

/**
 * 确保该包的产物在（指纹没变、且**这次要的出口**都在就直接用）。
 *
 * 缓存是**按包聚合**的（一个包一个目录、出口各有自己的产物文件），而构建**按请求触发单出口**——
 * 所以命中判据必须带上"这次要的出口在不在"：只比指纹会把"先请求 `zustand/middleware`、再请求
 * `zustand/vanilla`"判成命中，第二个出口就 404 了。指纹变了才丢掉旧目录重来，否则增量合并。
 *
 * **同一个包的构建排队串行**：产物目录是包级共享的（还会被重建时清理），并发跑会互相删掉对方的产物——
 * 首屏那几十个请求是同时在飞的，`zustand/vanilla` 与 `zustand/shallow` 撞在一起就丢产物、页面 404。
 *
 * **不切进程 cwd**（这里曾经 `process.chdir(options.repoRoot)` 再恢复）：`process.chdir` 是**进程级全局**，
 * 而 `zephyr dev` 是长驻服务——两个并发的构建请求会互相踩 cwd，谁后 chdir 谁就决定了别人的解析根；
 * 在 worker 线程里它更是直接抛 `process.chdir() is not supported in workers`。
 *
 * 解析根改成**逐项显式**给，三件事都不读 cwd：入口是绝对路径（`options.input` 的值）、
 * 模块解析用顶层 `tsconfig`（{@link resolveTsconfigPath}，绝对路径）、
 * 装饰器由 `transform.decorator.legacy` 打开。`bundle.spec` 的「装饰器在产物里必须已被转译，
 * 且**不依赖进程 cwd**」那条守着这个性质——它会把进程 cwd 切到别处再构建。
 *
 * @param options - 见 {@link BundleOptions}。
 * @returns 产物映射；`input` 为空时 undefined。
 */
/**
 * rolldown 的模块解析输入（外置/官方包祖先链里没有 tsconfig）。**不含装饰器开关**：
 * 那份开关的 home 是项目 tsconfig，这里再写一次只会让 rolldown 报字段冲突。
 *
 * **惰性求值**：`new URL(..., import.meta.url)` 在非 `file:` 环境（浏览器、happy-dom 里的渲染测试）
 * 会抛 `The URL must be of scheme file`。这条链只在宿主打包时用，顶层求值没有任何必要，
 * 却会让**任何** import 到这个模块的代码在浏览器侧直接崩。
 */
function resolveTsconfigPath(): string {
  return federationTsconfigPath();
}

export async function bundlePackage(options: BundleOptions): Promise<Bundled | undefined> {
  const key = cacheKeyOf(options.name, options.version);
  // 同一个包**排队**：产物目录包级共享，而"这次要的出口"可能已经在上一轮里产出（第二个请求跑到
  // `bundlePackageOnce` 开头就会命中缓存，不会重建）。
  const previous = building.get(key) ?? Promise.resolve();
  const task = previous
    .catch(() => undefined)
    .then(() => withBuildSlot(() => bundlePackageOnce(options, key)));
  building.set(key, task);
  try {
    // **排队要等它做完，但不能无限等**：首屏那几十个请求都在飞，同包的后来者排在队里是正常的；可要是
    // 一次构建卡死（原生绑定、磁盘），排队的人就永远挂在 pending——浏览器那边看不出所以然。超时如实抛。
    return await withTimeout(task, BUILD_TIMEOUT_MS, `${options.name}@${options.version} 构建超时`);
  } finally {
    if (building.get(key) === task) building.delete(key);
  }
}

/**
 * 同时在跑的构建数上限。
 *
 * 每次联邦构建都是一次完整的 vite build（自建实例、加载插件、跑 rolldown），首屏那两百多个包**一起上**
 * 只会互相拖慢、把内存吃满——排队反而更快。要调就设 `DSH_BUNDLE_CONCURRENCY`。
 */
const MAX_CONCURRENT_BUILDS = Math.max(1, Number(process.env["DSH_BUNDLE_CONCURRENCY"] ?? 8));
let runningBuilds = 0;
const buildQueue: (() => void)[] = [];

/**
 * 排队/构建的等待上限：等它做完，但不无限等（卡死的构建要如实报出来，而不是让请求挂在 pending）。
 *
 * 默认 30s：一次联邦构建实测在 1~3s 量级，超过这个数就是卡住了，早报比晚报有用。
 * 改它设 `DSH_BUNDLE_TIMEOUT_MS`。
 */
const BUILD_TIMEOUT_MS = Math.max(1_000, Number(process.env["DSH_BUNDLE_TIMEOUT_MS"] ?? 30_000));

/** 给一个 promise 加超时；超时如实抛，不返回兜底值。 */
async function withTimeout<T>(work: Promise<T>, ms: number, subject: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${subject}（超过 ${String(ms)}ms）`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function withBuildSlot<T>(work: () => Promise<T>): Promise<T> {
  if (runningBuilds >= MAX_CONCURRENT_BUILDS) {
    await new Promise<void>((resolve) => buildQueue.push(resolve));
  }
  runningBuilds += 1;
  try {
    return await work();
  } finally {
    runningBuilds -= 1;
    buildQueue.shift()?.();
  }
}

/** 排队中/在跑的包级构建（键是缓存目录名）。 */
const building = new Map<string, Promise<Bundled | undefined>>();

/**
 * **资产原字节复制**：名字就是出口名（扩展名不换），并记进产物清单。
 *
 * 它们的地址末段就是 `<出口名>` 那一段（见 {@link productFileNameOf}）；交给 rolldown 的话落的是
 * `assets/<name>-<hash>.<ext>`——不同形就是 404，而这类 404 构建期看不出来。
 * @param options - 产物目录、缓存键、资产（出口名 + 源文件）与清单。
 */
async function copyRawAssets(options: {
  readonly outDir: string;
  readonly key: string;
  readonly assets: readonly (readonly [string, string])[];
  readonly files: Record<string, string>;
}): Promise<void> {
  for (const [exportName, entry] of options.assets) {
    await mkdir(dirname(join(options.outDir, exportName)), { recursive: true });
    await copyFile(entry, join(options.outDir, exportName));
    options.files[exportName] = `${options.key}/${exportName}`;
  }
}

async function bundlePackageOnce(
  options: BundleOptions,
  key: string,
): Promise<Bundled | undefined> {
  const wanted = Object.keys(options.input);
  options.log?.(
    `[bundle-in] ${options.name}: input=${wanted.join(",")} cache=${options.cacheRoot}\n`,
  );
  if (wanted.length === 0) return undefined;
  const outDir = join(options.cacheRoot, key);
  const manifestPath = join(outDir, ".files.json");
  options.log?.(`[bundle-rev] ${options.name}: hash-start watch=${options.watch.join(",")}\n`);
  const rev = await contentRev(options.watch);
  options.log?.(`[bundle-rev] ${options.name}: hash=${rev}\n`);
  const cached = await jsonFileOf(manifestPath);
  const fresh = stringOf(cached, "rev") === rev;
  const files = fresh ? stringRecordOf(propertyOf(cached, "files")) : {};
  if (fresh && wanted.every((name) => name in files)) {
    // 缓存命中也要重放「外部依赖的包根」：路由随后按地址来取产物时要用它（冷路径在构建时回调过）。
    if (options.onResolved !== undefined) {
      for (const [dep, depVersion, depRoot] of resolvedEntriesOf(propertyOf(cached, "resolved"))) {
        options.onResolved(dep, depVersion, depRoot);
      }
    }
    return { rev, files: new Map(Object.entries(files)) };
  }

  // **同一份配置**：CSS / 资产 / `?raw` / node 内置替身与 dev 用的是同一个插件；只有 alias 由调用方给。
  // 资产走 `threshold`：产品是我们自己落盘、自己服务的，大图产出独立文件即可，不必塞进 JS 里当 base64。
  // **本包视角**的版本表：外置名单与地址里的版本都从它来（见 `resolvableVersionsOf`）。
  const resolved: Array<[string, string, string]> = [];
  const resolvable = await resolvableVersionsFor(
    key,
    options.manifestOf,
    (dep, depVersion, depRoot) => {
      resolved.push([dep, depVersion, depRoot]);
      options.onResolved?.(dep, depVersion, depRoot);
    },
    [options.appManifest, ...sharedRuntimeManifests(options.appManifest)].filter(
      (value): value is string => value !== undefined,
    ),
  );
  // **外置名单**：按每份副本自己的清单逐条算出"能解析到入口的说明符"（同一份副本只算一次）。
  const copies = new Map<string, { readonly name: string; readonly root: string }>();
  for (const [name, , root] of resolved) {
    if (NODE_BUILTIN.test(name)) continue;
    copies.set(`${name}\u0000${root}`, { name, root });
  }
  const external = (
    await Promise.all(
      [...copies.values()].map((copy) => externalizableSpecifiersOf(copy.name, copy.root)),
    )
  ).flat();

  const plugins: (PluginOption | Plugin)[] = [
    // alias：rolldown 的 `resolve.alias` 只吃"字符串 → 字符串"的对象，而我们的 alias 带正则
    // （`^@/`）——用一个最小插件表达，放在最前面（它相当于 vite 里 `enforce: "pre"` 的那一层）。
    {
      name: "dsh-alias",
      resolveId: (source: string): string | undefined => {
        for (const { find, replacement } of options.alias) {
          if (typeof find === "string" ? source.startsWith(find) : find.test(source)) {
            return source.replace(find, replacement);
          }
        }
        return undefined;
      },
    },
    browserProcessPlugin(),
    cssInlinePlugins({
      name: key,
      assets: "threshold",
      // 资产地址要是**联邦地址**：`assets/…` 只相对页面，而这条链的资产由我们自己的路由按
      // `/_zephyr/@modules/<pkg>@<ver>/assets/…` 服务（清单是唯一真相）。
      assetUrl: (file) => `${CLIENT_MODULES_PREFIX}/${key}/${file}`,
      // 跨包 `@import` 是**包引用**：交给闪电在构建期就地展开（指向地址只会让浏览器按样式表解析那份
      // JS 产物，规则被忽略）。解析按引用方走，资产按各自的目录归位。
      importTargetOf: async (specifier, from) => await resolveCssImport(specifier, from),
      // 跨包的**样式出口**（`@morlay/zephyr-app/client/base.css`、`katex/dist/katex.min.css` 这类）不进内联：
      // 外置名单里本来就有它（{@link externalizableSpecifiersOf} 按 `exports` 算的），产物也早就产出——内联进来
      // 会让那条产物变成「盘上有、无人引用」，并把样式的注入位次从"按 import 顺序"挪到"本产物末尾"。
      isFederatedStylesheet: (specifier: string) => isExternalSpecifier(specifier, external),
    }),
    clientAssetPlugin({ assets: "threshold", nodeStub: options.nodeStub }),
    // **外置名单 = 逐条说明符**（`node:*` 除外——它走 `clientAssetPlugin` 的浏览器替身）。
    //
    // 这件事交给这个内置插件而不是顶层 `external`：CJS 模块 `require` 一个外置依赖时，rolldown 默认保留
    // `require` 语义（产物里是运行期必抛的 `__require(...)`——浏览器没有 `require`），而这个插件把这类
    // require 转成 ESM import。它**必须独占**外置名单：顶层 `external` 一旦也列了同一个模块，它就整块跳过，
    // 产物里又留下 `require`。
    //
    // 名单不是"包名"：`包名 + 源码路径`（`pkg/src/x.ts`）在清单里没有出口，外置它就是一条构建期看不见的
    // 404。逐条按 `exports` 解析（{@link externalizableSpecifiersOf}），解析得到的才外置成地址，其余的
    // 内联进当前产物。
    //
    // 名单只有这一个 home：顶层 `external` 不能再列同一个模块（插件会整块跳过，产物里留下 `__require`）。
    esmExternalRequirePlugin({ external }),
  ];

  const startedAt = Date.now();
  options.log?.(`[bundle-build] ${options.name}: rolldown start\n`);
  // 入口补偿：按**模块类型**决定直通 / CJS 具名导出包装 / CSS 包装。
  //
  // 类型判定走 `moduleKindOf`（扩展名 + 最近的 `package.json` + Node 的语法检测），不靠正则猜源码：
  // 「含 `exports.` 子串」会把注释里的 `re-exports.` 也当成 CJS，反过来给纯 ESM 加 `import mod from …`
  // 而构建失败；而 `.js` 没有 `type` 时到底是哪种，只有语法检测答得准。
  const input: Record<string, string> = {};
  /** 产物**原样保留**的出口（资产）：原字节复制，不进 rolldown。 */
  const rawAssets: Array<[string, string]> = [];
  const entryShims = new Map<string, string>();
  for (const [exportName, entry] of Object.entries(options.input)) {
    // **产物形态由出口名定**（与 {@link urlOf} 同一条函数 {@link productFileNameOf}）：原样保留的就是资产
    // ——原字节复制、不进 rolldown（图片 / 字体被当模块打包后落的是 `assets/<name>-<hash>.png`，与地址
    // 末段的 `<出口名>` 不同形，就是 404）。反过来说，进 rolldown 的产物名一律 `<出口名>.js`。
    if (productFileNameOf(exportName) === exportName) {
      rawAssets.push([exportName, entry]);
      continue;
    }
    if ((await moduleKindOf(entry)) === "cjs") {
      const shim = await cjsShimOf({
        name: options.name,
        exportName,
        entry,
        from: entry,
        ...(options.log === undefined ? {} : { log: options.log }),
      });
      if (shim !== undefined) entryShims.set(shim.id, shim.code);
      if (shim !== undefined) {
        input[exportName] = shim.id;
        continue;
      }
    }
    // CSS 入口只包一层 side-effect import：跨包 `@import` 的改写由样式插件统一做（`rewriteImports`），
    // 不再另写一份 `*.imports.css` 构建中间物。
    input[exportName] = (await cssShimOf({ exportName, entry, outDir })) ?? entry;
  }
  if (entryShims.size !== 0) {
    plugins.push({
      name: "dsh-entry-shims",
      resolveId(source: string): string | undefined {
        return entryShims.has(source) ? source : undefined;
      },
      load(source: string): string | undefined {
        return entryShims.get(source);
      },
    });
  }
  // **只有资产时没有可编的入口**：`input` 为空就是一次空构建，而资产不需要打包——落盘 + 清单直接返回。
  if (Object.keys(input).length === 0) {
    await copyRawAssets({ outDir, key, assets: rawAssets, files });
    await writeFile(manifestPath, `${JSON.stringify({ rev, files, resolved }, null, 2)}\n`, "utf8");
    return { rev, files: new Map(Object.entries(files)) };
  }
  const bundle = await rolldown({
    // 浏览器平台：按 exports 条件的 browser/import 选入口，并按浏览器语义处理 CJS。
    platform: "browser",
    input,
    plugins,
    // 外置/官方包祖先链里没有 tsconfig：显式指一份（顶层 `tsconfig`，rolldown 用它做模块解析）。
    // 调用方给了就用调用方的。
    tsconfig: options.tsconfig ?? resolveTsconfigPath(),
    transform: {
      // **浏览器 baseline**（vite 8 的默认那组：Chrome 111 / Edge 111 / Firefox 114 / Safari 16.4）。
      // 直出后没有 `build.target: "baseline-widely-available"` 那层展开，这里自己写全。不要图省事写
      // `esnext` 或留空——目标一低，oxc 就给类字段、可选链这些逐个加降级 helper，产物里全是奇怪的垫片。
      target: ["chrome111", "edge111", "firefox114", "safari16.4"],
      // 装饰器：legacy（与项目 tsconfig 的 `experimentalDecorators: true` 同一套语义）。
      //
      // 为什么这里还必须再写一次（而不是只靠 tsconfig）：顶层 `tsconfig` 只影响**模块解析**，
      // 外置/官方包（住在 `node_modules/.pnpm/…`、祖先链里没有 tsconfig）的装饰器不会因此被转译——
      // `bundle.spec` 的「没有 tsconfig 祖先」那条用真实产物守着这个差别。
      // 代价是 rolldown 会提示 `[CONFIGURATION_FIELD_CONFLICT]`（两处声明同一件事），**那是预期的**。
      decorator: { legacy: true },
      // 浏览器没有 `process`：精确替换 `process.env`，裸 `process` 再给一个空壳——`immer` 这类包会在
      // 模块顶层读它，漏掉就是一个 `process is not defined` 把整份产物带下去。
      define: {
        "process.env": "{ env: {} }",
        process: "{ env: {} }",
      },
    },
    // `[CONFIGURATION_FIELD_CONFLICT]`（`experimentalDecorators` 被 `transform.decorator.legacy` 覆盖）：
    // 两处声明同一件事是**有意**的（顶层 `tsconfig` 只影响模块解析，外置包的装饰器要靠这里），
    // 这条提示没有信息量，也不随代码变化——过滤掉；其余日志照原样交给默认处理。
    onLog: (level, log, defaultHandler) => {
      if (log.code === "CONFIGURATION_FIELD_CONFLICT") return;
      defaultHandler(level, log);
    },
  });
  const { output: items } = await bundle.generate({
    // CJS→ESM 的互操作交回 rolldown（不再手写具名导出包装）：named 让 CJS 的键成为具名导出，
    // interop auto 让 `module.exports = require(… )` 这类入口同时保留 default 与具名导出。
    exports: "named",
    format: "es",
    // **不保留注释**：rolldown 给内联的 CJS 模块会打一行 `// <相对源文件路径>`
    // （`node:*` 的替身就是 `.cjs`，于是产物里出现 `// ../../packages/zephyr/zephyr-dev/src/node-stub/…`）。
    // 那是**构建机的目录布局**：产物要整目录分发，里面不该有构建仓库的路径。
    // 取值 `false` 而不是对象：对象只控 legal / annotation / jsdoc 三类，挡不住这种普通行注释。
    comments: false,
    // 出口名可以含 `/`（子路径出口：`helpers/decorate`），rolldown 会建父目录。
    // **`<出口名>.js` 与 {@link productFileNameOf} 是同一件事**：地址末段就是这里定的名字。
    entryFileNames: "[name].js",
    // 拆出来的块落**自己的前缀**（与资产 `assets/` 并列）：它们不是"包的出口"——出口名要回源码里找目标，
    // 而块没有源码对应（`src/chunk-abc.js` 不存在）。与出口共用一段 URL，服务端就只能把它当出口、落空。
    chunkFileNames: "chunks/[name]-[hash].js",
    // 资产统一落在 `assets/` 下、带内容 hash：路由按这个前缀把它们当文件吐，
    // 出口产物与资产不混在一个命名空间里。
    assetFileNames: "assets/[name]-[hash][extname]",
    // **产物里不留构建机路径**：rolldown 给内联的 CJS 模块打一行 `// <相对源文件路径>`，而 `node:*`
    // 的替身就是 `.cjs`——产物里于是出现 `// ../../packages/zephyr/zephyr-dev/src/node-stub/…`。
    // 那是**构建机的目录布局**：产物要整目录分发（一条判据就是「产物里 grep 不到构建器的包名」），
    // 里面不该有仓库路径。`comments: false` 挡不住这一行（它不是 legal / annotation / jsdoc 三类），
    // 只能在 `renderChunk` 里按形状删。
    plugins: [
      {
        name: "dsh-strip-path-comments",
        renderChunk(code: string) {
          const kept = code
            .split("\n")
            .filter((line) => !PATH_COMMENT.test(line.trim()))
            .join("\n");
          return kept === code ? null : { code: kept, map: null };
        },
      },
    ],
    // 外置说明符 → 联邦地址（`/_zephyr/@modules/<pkg>@<ver>/…`）。
    paths: (id: string) =>
      urlOf(id, {
        versions: resolvable,
        ...(options.clientRows === undefined ? {} : { clientRows: options.clientRows }),
      }),
  });
  await bundle.close();
  options.log?.(
    `[bundle-build] ${options.name}: rolldown done ms=${String(Date.now() - startedAt)}\n`,
  );

  if (!items.some((item) => item.type === "chunk")) {
    options.log?.(
      `[bundle] ${options.name}: 输出为空（input=${wanted.join(",")} outputs=${String(items.length)}）\n`,
    );
    return undefined;
  }
  // 指纹没变就**增量合并**：别的出口的产物还在磁盘上、还在 manifest 里，删了就得让它们重新构建一次。
  //
  // 指纹变了也**不整目录删**：这个缓存是**跨进程共用**的（同时跑 `dev --web` 与桌面 dev 是常态），删掉整个
  // 目录会把另一个进程刚写的产物一起带走，表现为偶发 404。产物名本身带语义（出口名 / 资产 hash），直接
  // 覆盖即可；旧的字节留在盘上不碍事。
  await mkdir(outDir, { recursive: true });
  await copyRawAssets({ outDir, key, assets: rawAssets, files });
  for (const item of items) {
    if (item.type !== "chunk") continue;
    // 出口名可以含 `/`（子路径出口：`helpers/decorate`），落盘要先把父目录建出来。
    await mkdir(dirname(join(outDir, item.fileName)), { recursive: true });
    await writeFile(join(outDir, item.fileName), item.code, "utf8");
    // **出口产物**按出口名进清单（路由按出口名找它）；**拆出来的块**（`import()` 各成 chunk）按文件名——
    // 引它的产物写的就是那个名字（`./chunk-<hash>.js`），它没有第二个身份。只记出口名的话这些块不在清单里，
    // 路由按清单服务就 404，浏览器报 "does not provide an export named …"。
    files[item.isEntry ? item.name : item.fileName] = `${key}/${item.fileName}`;
  }
  // 资产也进清单（键就是它在包内的相对路径 `assets/<name>-<hash>.<ext>`）：清单是"这个包产出里有什么"
  // 的**唯一真相**——路由按它服务资产，缓存命中/增量合并也照它判断，不必去猜目录里躺了什么。
  for (const asset of items) {
    if (asset.type !== "asset") continue;
    await mkdir(dirname(join(outDir, asset.fileName)), { recursive: true });
    await writeFile(join(outDir, asset.fileName), asset.source ?? "");
    files[asset.fileName] = `${key}/${asset.fileName}`;
  }
  await writeFile(manifestPath, `${JSON.stringify({ rev, files, resolved }, null, 2)}\n`, "utf8");
  // 指纹进地址用的表（{@link revs}）：**每次构建后更新**——同一会话里后构建的产物引用它时就能带上
  // 当前指纹（浏览器于是可以长缓存那一份）。
  //
  // 这样会自然产生"同一个包的两种 URL"（上一轮落盘的产物写的是旧指纹、这一轮写的是新指纹）——**不要紧**：
  // 服务端对指纹不匹配的请求一律**重定向到当前指纹**（见 `serveFederation`），所有引用最终落到同一个 URL，
  // 不会出现两份模块实例（那才是致命的：react 会报 `Cannot read properties of null (reading 'useContext')`）。
  return { rev, files: new Map(Object.entries(files)) };
}

/**
 * 一个出口的**浏览器入口**：条件顺位与「文件存在才选中」在 `internal/resolve` 的 {@link exportTargetOf}
 * （与 dev 服务面同一份算法），这里只补**物理回退**。
 *
 * 物理回退是 node 的 CJS 语义：清单没覆盖的子路径按约定位置找（`picomatch/posix` 就是 `posix.js`）——
 * 不这么做就没了一整类老包的入口。
 * @param root - 包根。
 * @param subpath - 出口名（`client`、`dist/katex.min.css`）；省略表示包根出口。
 * @returns 入口绝对路径；解析不出来时 undefined。
 */
export async function browserEntryOf(root: string, subpath?: string): Promise<string | undefined> {
  const target = await exportTargetOf(root, subpath);
  if (target !== undefined) return target;
  return subpath === undefined ? undefined : await fileInPackage(root, subpath);
}

/**
 * 一个说明符的入口：按**引用方**解析包根（pnpm 的软链由 node 解开），再按 {@link browserEntryOf} 选入口。
 *
 * 不用 `createRequire().resolve`：那是 `require` 条件，双面入口的包会拿到 UMD/CJS 那一份。
 * @param from - 解析基准（引用方的文件或清单）。
 * @param name - 说明符（`pkg` 或 `pkg/sub`）。
 * @returns 入口与版本；解析不到时 undefined。
 */
export async function dependencyEntry(
  from: string,
  name: string,
): Promise<{ entry: string; version: string } | undefined> {
  const bare = packageNameOf(name) || name;
  const subpath = name === bare ? undefined : name.slice(bare.length + 1);
  let manifest: string | undefined;
  try {
    manifest = findPackageJSON(bare, pathToFileURL(from).href);
  } catch {
    return undefined;
  }
  if (manifest === undefined) return undefined;
  const parsed = await jsonFileOf(manifest);
  const entry = await browserEntryOf(dirname(manifest), subpath);
  if (entry === undefined) return undefined;
  return { entry, version: stringOf(parsed, "version") ?? "0.0.0" };
}

/** 从入口文件向上找它所属包的 `package.json`。 */
async function packageJsonNear(file: string): Promise<string> {
  let directory = dirname(file);
  for (;;) {
    const candidate = join(directory, "package.json");
    if (
      await readFile(candidate, "utf8").then(
        () => true,
        () => false,
      )
    )
      return candidate;
    const parent = dirname(directory);
    if (parent === directory) return candidate;
    directory = parent;
  }
}
