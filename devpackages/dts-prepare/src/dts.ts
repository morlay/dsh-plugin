import { spawn } from "node:child_process";
import { copyFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { rolldown } from "rolldown";
import { dts } from "rolldown-plugin-dts";

// 声明产物分两步拼出来：一步是**全仓一次**的类型图——`generateWorkspaceDts` 拿根 `tsconfig.json` 扫一遍，
// 声明树落在 `<root>/target/dts/`；另一步就是这里——按路径取某个包那份声明、合并成单文件。
//
// 为什么拆开：`rolldown-plugin-dts` 默认给**每个包各建一次类型图**（实测单包 dts 4.8s，占该包构建 82%），
// 一个仓库 27 个包就是重复 27 次。共享一份全仓类型图后，每包只剩合并（几十毫秒）。这里用的是它的
// `dtsInput` 模式：入口本身就是已有声明，它不建 program。
//
// 相对路径的基准取**声明树里的包目录**（不是仓库根），这样产物里的 `//#region` 注释与按源码生成时一致
// （`src/types.d.ts` 而不是 `target/dts/packages/.../src/types.d.ts`）。

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export type EmitDtsOptions = {
  /** 包目录（绝对路径）。 */
  cwd: string;
  /** 仓库根（把包目录换算成声明树里的相对路径）。 */
  root: string;
  /** 声明树根：`<root>/target/dts/`。 */
  dtsRoot: string;
  /** 入口名 → 源码路径（相对包目录），如 `{ index: "./src/index.ts" }`。 */
  entries: Record<string, string>;
  /** 产物目录（相对包目录或绝对），默认 `dist`。 */
  outDir?: string;
  /** 留在产物外的包，默认所有 bare specifier——声明里的上游 / 第三方类型靠 import 引用，不展开。 */
  external?: (id: string) => boolean;
};

export async function emitDts(options: EmitDtsOptions): Promise<void> {
  const { cwd, root, dtsRoot, entries } = options;
  const dtsCwd = join(dtsRoot, relative(root, cwd));
  const input: Record<string, string> = {};
  for (const [name, entry] of Object.entries(entries)) {
    const relativeEntry = entry.replace(/^\.\//u, "").replace(/\.(?:tsx?|mts|cts)$/u, ".d.ts");
    const file = join(dtsCwd, relativeEntry);
    if (!(await pathExists(file))) {
      throw new Error(`声明缺失: ${file}（先跑 target/dts 的全仓声明生成）`);
    }
    input[name] = file;
  }
  const bundle = await rolldown({
    input,
    cwd: dtsCwd,
    external: options.external ?? ((id: string) => !id.startsWith(".") && !isAbsolute(id)),
    // `sideEffects: true`：声明里的裸 import（`import "@deepseek-ai/dsh-session"`）是**类型增强的副作用**，
    // 默认的 tree-shaking 会把它删掉，消费方的 `declare module` 合并就落空了。
    plugins: [dts({ dtsInput: true, cwd: dtsCwd, sideEffects: true })],
  });
  const declaredOutDir = options.outDir ?? "dist";
  const outDir = isAbsolute(declaredOutDir) ? declaredOutDir : join(cwd, declaredOutDir);
  try {
    await bundle.write({
      dir: outDir,
      format: "es",
      entryFileNames: "[name].d.mts",
      chunkFileNames: "[name]-[hash].d.mts",
      sourcemap: false,
    });
    // 双格式包的 client 半在产物里出 ESM 与 CJS 两份，出口清单的 `types` 指 ESM 那份（`.d.mts`）；
    // 声明内容两者一致，所以这里把 ESM 那份复制成 CJS 那份，CJS 消费方（工厂那条链）也有声明可读。
    if (Object.hasOwn(entries, "client")) {
      const esm = join(outDir, "client.d.mts");
      if (await pathExists(esm)) await copyFile(esm, join(outDir, "client.d.cts"));
    }
  } finally {
    await bundle.close();
  }
}

// 声明树的 include 是**少数几条 glob**，覆盖范围由 `pnpm ls -r` 的包清单**校验**：
// 那是「仓里有哪些包」的权威答案，不在这里另抄一份，也不手解析 `pnpm-workspace.yaml`
// （YAML 有 `!` tag / 行内数组 / 引号等写法，手解析迟早静默漏包）。
//
// 为什么要校验而不是直接信 glob：`vendor/deepseek-harness/vendor/im/*` 那五个包一度漏在 glob 里，
// 而 `experimental/im` 的声明 import 着它们的类型——漏了不报错，只是静默留一批解析不到的 import。
// 现在任何不在 glob 覆盖内的包都会让这一步直接抛错，报出是哪个包。
//
// 为什么不是直接用根配置的 `include: ["**/*"]`：那会把 `apps/*/target` 下的源码副本（几百份第三方
// 源码，进 program 会让 tsgolint panic）、`tests/fixtures` 里的假包、`.agents/skills` 的执行器一并拖进来——
// 后两者产出的声明没有任何消费方。所以这里是**收窄**根口径，不是另一套口径。
const DTS_INCLUDE = [
  "packages/*/*/src/**/*",
  "devpackages/*/src/**/*",
  "apps/*/src/**/*",
  "vendor/deepseek-harness/packages/*/*/src/**/*",
  "vendor/deepseek-harness/vendor/*/src/**/*",
  // 上游二级 vendor 布局（`vendor/im/{core,element,adapter-*,markdown}`）：`vendor/*` 只到 `im/` 那一层，
  // 而 `im/` 自己没有 `src/`，所以这几个包要单独一条。
  "vendor/deepseek-harness/vendor/im/*/src/**/*",
  "vendor/deepseek-harness/native/*/packages/*/src/**/*",
] as const;

// 测试文件不进声明树：它们的推断类型常指向 vitest / 测试夹具里的私有类型，写不出具名引用（TS2883）。
const DTS_EXCLUDE = ["**/__tests__/**"] as const;

/**
 * 把 `DTS_INCLUDE` 补成相对临时配置目录的路径，并先用 `pnpm ls -r` 的包清单校验它没漏包。
 *
 * 只校验「有 `src/` 的包」：`native/*` 预编译包、纯配置包没有源码面，本来就不出声明，
 * 不该因为它们的路径形状不在 glob 覆盖内就报错。
 *
 * @param root - 仓库根。
 * @param configDir - 临时配置所在目录（`include` 按它解析）。
 * @returns 可直接写进临时配置的 include 模式。
 * @throws `DTS_INCLUDE` 有包没覆盖到时（报出漏了哪些包）。
 */
async function workspaceSrcPatterns(root: string, configDir: string): Promise<string[]> {
  const packages = await listWorkspacePackages(root);
  const uncovered = packages.filter((dir) => ! DTS_INCLUDE.some((glob) => matchesGlob(dir, glob)));
  if (uncovered.length > 0) {
    const names = uncovered.join(", ");
    throw new Error(`DTS_INCLUDE 漏了 ${String(uncovered.length)} 个 workspace 包：${names}`);
  }
  const prefix = relative(configDir, root).split(sep).join("/");
  return DTS_INCLUDE.map((glob) => (prefix === "" ? glob : `${prefix}/${glob}`));
}

/**
 * `pnpm ls -r --depth -1 --json` 给出的 workspace 包目录（相对仓库根）。
 * @param root - 仓库根。
 * @returns 包目录列表，如 `vendor/deepseek-harness/vendor/im/core`。
 */
async function listWorkspacePackages(root: string): Promise<string[]> {
  const raw = await runCapture("pnpm", ["ls", "-r", "--depth", "-1", "--json"], root);
  const listed: { path: string }[] = JSON.parse(raw);
  const dirs = listed
    .map((entry) => relative(root, entry.path).split(sep).join("/"))
    .filter((dir) => dir !== "" && ! dir.startsWith(".."));
  // 只留有源码面的包：`native/*` 预编译包、纯配置包没有 `src/`，本来就没有声明可出。
  const withSrc = await Promise.all(
    dirs.map(async (dir) => ((await pathExists(join(root, dir, "src"))) ? dir : "")),
  );
  return withSrc.filter((dir) => dir !== "");
}

/**
 * 判据：`dir` 是否落在某条 include glob 的前缀段里（只比目录前缀，不展开文件）。
 * @param dir - 包目录（相对仓库根）。
 * @param glob - `DTS_INCLUDE` 里的一条。
 * @returns 是否被覆盖。
 */
function matchesGlob(dir: string, glob: string): boolean {
  // glob 前缀段以 `src` 收尾，包目录本身不含 `src`，所以拿 `${dir}/src` 去比。
  const head = glob.slice(0, glob.indexOf("/**"));
  const pattern = head
    .split("/")
    .map((segment) => (segment === "*" ? "[^/]+" : segment.split(".").join("\\.")))
    .join("/");
  return new RegExp(`^${pattern}$`, "u").test(`${dir}/src`);
}

/**
 * 全仓声明生成：拿根 `tsconfig.json` 扫一遍，声明树落 `target/dts`，供 `emitDts` 与 typert 生成取用。
 *
 * 临时配置只写 `include`/`exclude`（一个 `extends` 加两行），其余全部走根配置：
 * `declaration`/`emitDeclarationOnly`/`noEmit`/`outDir`/`rootDir`/`paths` 根上都有，
 * 实测逐项去掉都不会带来产物差异。
 *
 * @param root - 仓库根。
 */
export async function generateWorkspaceDts(root: string): Promise<void> {
  const outDir = dtsRootOf(root);
  await rm(outDir, { recursive: true, force: true });
  const config = join(root, ".tmp", "dts.json");
  // 临时配置在 `.tmp/` 下：`extends` 的根配置里 `outDir`/`rootDir` 仍按**根配置所在目录**解析，
  // 所以这两个不用在这里重写一遍。而 `include`/`exclude` 是按**本文件目录**解析的，得补上前缀。
  const configDir = dirname(config);
  const prefix = relative(configDir, root).split(sep).join("/");
  const sub = (pattern: string): string => (prefix === "" ? pattern : `${prefix}/${pattern}`);
  const includePatterns = await workspaceSrcPatterns(root, configDir);
  await mkdir(configDir, { recursive: true });
  await writeFile(
    config,
    `${JSON.stringify(
      {
        extends: join(root, "tsconfig.json"),
        compilerOptions: {
          // tsrs 扩展：只要 emit、不跑类型诊断。声明生成是产物步骤，类型门禁归 `just lint` 的 oxlint；
          // 去掉它，这里会先撞上 800+ 个与声明无关的诊断（完整 face 上实测 exit 1）。
          noCheck: true,
          // 根配置开了 `composite` + `incremental`（配 `tsc -b` 的增量缓存）。这里是**一次性全量 emit**，
          // 用不上增量，而且两者会在 `.tmp/` 旁留一份 `dts.tsbuildinfo`。两者必须成对关：
          // 只关 `incremental`，tsc 报 TS6379（composite 不许关增量）；只关 `composite`，仍会写缓存。
          composite: false,
          incremental: false,
        },
        include: includePatterns,
        exclude: DTS_EXCLUDE.map(sub),
      },
      null,
      2,
    )}\n`,
  );
  console.log(`[dts] workspace -> ${outDir}`);
  // `tsrs` 是 tsc 的 Rust 移植（同版本线：`7.1.0-beta` ↔ `tsrs 7.1.0-beta.tsrs5`），CLI 与 `tsc` 同形。
  await run("pnpm", ["exec", "tsrs", "-p", config], root);
}

/**
 * 跑一条命令并收它的 stdout（非零退出照样抛错）。
 * @param command - 可执行文件。
 * @param args - 参数。
 * @param cwd - 工作目录。
 * @returns stdout 全文。
 */
function runCapture(command: string, args: readonly string[], cwd: string): Promise<string> {
  return new Promise((resolveCapture, rejectCapture) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "inherit"] });
    let stdout = "";
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.on("error", rejectCapture);
    child.on("close", (code) => {
      if (code === 0) resolveCapture(stdout);
      else rejectCapture(new Error(`命令失败: ${command} ${args.join(" ")}（exit ${String(code)}）`));
    });
  });
}

async function run(command: string, args: readonly string[], cwd: string): Promise<void> {
  await new Promise<void>((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, stdio: "inherit" });
    child.on("error", rejectRun);
    child.on("close", (code) => {
      if (code === 0) resolveRun();
      else rejectRun(new Error(`命令失败: ${command} ${args.join(" ")}（exit ${String(code)}）`));
    });
  });
}

/** 路径存在与否（任何 stat 失败都算不存在）。 */
async function exists(path: string): Promise<boolean> {
  return await stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * 确保声明树在：**谁先到谁生成，其余等锁**。
 *
 * 声明树是"一次生成、全仓共用"，但构建是**多包并行**的，所以这里用目录锁把它串起来：
 * 第一个进入的包生成，其它包轮询等待，之后各自从 `target/dts` 取自己那份。
 *
 * 这样 `just build` 不必再有个"先编译声明"的前置步骤——构建自己会把这件事做掉。
 * 锁是**目录**（`mkdir` 原子）：进程崩了会留下它，所以带一个陈旧阈值，超过就抢占。
 *
 * @param root - 仓库根。
 */
export async function ensureWorkspaceDts(root: string): Promise<void> {
  const outDir = dtsRootOf(root);
  // 判定"生成完了"要看**完成标记**，不能看目录在不在：tsc 一开工就会把目录建出来，
  // 别的包看到半成品就往下走，于是"声明缺失"。
  const doneMark = join(outDir, ".complete");
  if (await exists(doneMark)) return;
  const lockDir = join(root, "target", ".dts.lock");
  const staleMs = 10 * 60 * 1000;
  // 父目录先建好：锁本身必须用**非递归**的 `mkdir`——带 `recursive: true` 时目录已存在也不报错，
  // 那就不成其为锁了（人人都以为拿到了）。
  await mkdir(dirname(lockDir), { recursive: true });
  for (;;) {
    try {
      await mkdir(lockDir);
      break;
    } catch {
      // 拿不到锁：等一会儿再看——要么别人建好了声明树，要么那把锁陈了。
      if (await exists(doneMark)) return;
      const age = await stat(lockDir).then(
        (info) => Date.now() - info.mtimeMs,
        () => 0,
      );
      if (age > staleMs) await rm(lockDir, { recursive: true, force: true });
      await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    }
  }
  try {
    if (!(await exists(doneMark))) {
      await generateWorkspaceDts(root);
      await writeFile(doneMark, `${new Date().toISOString()}\n`, "utf8");
    }
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
}

/** 声明树根：仓库根的 `target/dts/`（`generateWorkspaceDts` 的产物，`emitDts` 的来源）。 */
export function dtsRootOf(root: string): string {
  return join(root, "target", "dts");
}

/** 从某个目录向上找仓库根（`pnpm-workspace.yaml` 所在处）。 */
export async function repoRootOf(from: string): Promise<string> {
  for (let current = resolve(from); ;) {
    if (await pathExists(join(current, "pnpm-workspace.yaml"))) return current;
    const parent = resolve(current, "..");
    if (parent === current) throw new Error(`找不到 pnpm-workspace.yaml（从 ${from} 向上）`);
    current = parent;
  }
}