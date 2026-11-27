import { spawn } from "node:child_process";
import { copyFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { rolldown } from "rolldown";
import { dts } from "rolldown-plugin-dts";

// 声明产物分两步拼出来：一步是**全仓一次**的类型图——`dts-project.ts` 让 tsgo 扫宿主 / client 两叶，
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
  const outDir = isAbsolute(options.outDir ?? "dist")
    ? (options.outDir as string)
    : join(cwd, options.outDir ?? "dist");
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

const UPSTREAM_SRC = [
  "vendor/deepseek-harness/packages/*/*/src/**/*",
  "vendor/deepseek-harness/vendor/*/src/**/*",
  "vendor/deepseek-harness/native/*/packages/*/src/**/*",
] as const;

// 两个 face 的扫描范围：宿主含全部产品源码（排除 client 半），client 只含 client 半——两半的 cordis Context
// 会在同一个 program 里合并同一批键，一个 program 看不了两边。
const FACES = {
  host: {
    include: ["packages/*/*/src/**/*", "devpackages/*/src/**/*", ...UPSTREAM_SRC],
    // bundle 包的浏览器半是固定文件 `src/dsh-bundle.client.ts`（不在 `src/client/` 下），
    // 按同一套面划分放给 client：宿主 face 不扫浏览器代码。
    exclude: ["**/src/client/**", "**/src/dsh-bundle.client.ts", "**/__tests__/**"],
  },
  client: {
    include: [
      "packages/*/*/src/client/**/*",
      "packages/*/*/src/dsh-bundle.client.ts",
      "vendor/deepseek-harness/packages/*/*/src/client/**/*",
      "vendor/deepseek-harness/vendor/*/src/client/**/*",
    ],
    exclude: ["**/__tests__/**"],
  },
} as const;

/** 全仓声明生成（一步）：tsgo 按两个 face 各扫一次，声明树落 `target/dts`，供 `emitDts` 与 typert 生成取用。 */
export async function generateWorkspaceDts(root: string): Promise<void> {
  const outDir = dtsRootOf(root);
  await rm(outDir, { recursive: true, force: true });
  for (const face of Object.keys(FACES) as (keyof typeof FACES)[]) {
    const config = join(root, ".tmp", `dts-${face}.json`);
    const base = relative(dirname(config), root).split(sep).join("/");
    const under = (pattern: string): string => (base === "" ? pattern : `${base}/${pattern}`);
    await mkdir(dirname(config), { recursive: true });
    await writeFile(
      config,
      `${JSON.stringify(
        {
          // 根 `tsconfig.json` 就是仓库统一的 TS 口径（`devpackages/devkit` 已移除）。
          extends: join(root, "tsconfig.json"),
          compilerOptions: {
            composite: false,
            incremental: false,
            declaration: true,
            emitDeclarationOnly: true,
            // 只要声明、不要诊断：这一步是产物生成，不是类型门禁（类型诊断归 `just lint` 的 oxlint）。
            noCheck: true,
            // 源文件之间用 `.ts` 扩展名互相引用（根 tsconfig 的 `allowImportingTsExtensions`），
            // 生成的声明里要把它们改写掉。**只在这一层开**：放在根上会让 lint 的 `tsc` 报 TS2877
            // （非相对路径的 `.ts` import 不会被改写）。
            rewriteRelativeImportExtensions: true,
            noEmit: false,
            outDir,
            rootDir: under("."),
            // 声明生成要能把推断类型**写成具名引用**（否则 `tsc` 报「inferred type cannot be named
            // without a reference to `AdaptedClass` / `Required` from node_modules/…」）。把 zephyr 的
            // 两个出口指回源码面，它们就落在 `rootDir` 里、名字可达。
            // TS 7 已移除 `baseUrl`，substitution 也只允许一个 `*`——所以这里是显式两条。
            paths: {
              "@morlay/zephyr": [under("packages/zephyr/zephyr/src/index.ts")],
              "@morlay/zephyr/compat": [under("packages/zephyr/zephyr/src/compat/index.ts")],
              // 上游有些包的 schema 推断类型里含 cosmokit 的 `Dict`，而 pnpm 布局下会解析到**嵌套**那份
              // （`llm-deepseek-account/node_modules/@deepseek-ai/cosmokit`），TS 就写不出具名引用。
              // 统一指回仓库里那一份。
              "@deepseek-ai/cosmokit": [
                under("vendor/deepseek-harness/vendor/cosmokit/src/index.ts"),
              ],
              // 同一类问题：`ctx.sessions` 的面里含 `SessionStore`，pnpm 布局下有的包按自己的
              // `node_modules/@deepseek-ai/dsh-session` 解析，声明里就写不出具名引用（TS2883）。
              "@deepseek-ai/dsh-session": [
                under("vendor/deepseek-harness/packages/core/session/src/index.ts"),
              ],
              "@deepseek-ai/cosmokit/src/misc.ts": [
                under("vendor/deepseek-harness/vendor/cosmokit/src/misc.ts"),
              ],
              // 同类问题：`ctx.uiSession.sessionStatus` 的面是上游 `ui-session-status` 的 `UiSessionStatus`，
              // pnpm 布局下 client 半按嵌套那份解析，声明里就写不出具名引用（TS2883）。指回仓库里那一份。
              "@deepseek-ai/dsh-client-ui-session-status": [
                under("vendor/deepseek-harness/packages/client/ui-session-status/src/index.ts"),
              ],
              // 同一类问题：`dsh-permission` 的装配函数推断类型里含 `PresetSpec["sandbox"]`（上游 `SandboxMode`），
              // 而 `@morlay/dsh-sandbox` 从 dependencies 移进 devDependencies 之后，声明里就写不出具名引用（TS2883）。
              "@deepseek-ai/dsh-sandbox": [
                under("vendor/deepseek-harness/packages/sandbox/sandbox/src/index.ts"),
              ],
              "@deepseek-ai/dsh-client-ui-session-status/client": [
                under(
                  "vendor/deepseek-harness/packages/client/ui-session-status/src/client/index.ts",
                ),
              ],
            },
          },
          include: FACES[face].include.map(under),
          exclude: FACES[face].exclude.map(under),
        },
        null,
        2,
      )}\n`,
    );
    console.log(`[dts] ${face} face -> ${outDir}`);
    // `tsrs` 是 tsc 的 Rust 移植（同版本线：`7.1.0-beta` ↔ `tsrs 7.1.0-beta.tsrs5`），CLI 与 `tsc` 同形。
    // 声明生成是纯产物步骤（`noCheck`），不需要 JS 版 tsc 的诊断能力（类型诊断归 `just lint` 的 oxlint）。
    await run("pnpm", ["exec", "tsrs", "-p", config], root);
  }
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
 * 声明树是"一次生成、全仓共用"（tsc 扫两个 face），但构建是**多包并行**的，所以这里用目录锁把它串起来：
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
