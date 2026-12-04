// 单包构建：`devkit build` 用 `pnpm -r exec` 在每个包目录里跑一次（包列表由 pnpm 决定）。
// 没有 TS 源码入口的包（`@morlay/dsh-oxc-node` 那种手写单文件）不打印、也不重建出口清单——
// 但 `repository` 仍要跟仓库根走：那是**唯一真源**在根清单的一位，手写包漏改一次就在 npm 上指向错仓库。
import { relative, join } from "node:path";
import { pathToFileURL } from "node:url";
import { propertyOf, stringOf } from "../shape.ts";
import { repoRootOf } from "@local/dts-prepare";
import { buildPackage, planOf } from "./compile.ts";
import { writeBuildManifest, type BundleRow } from "./package-exports.ts";
import { repositoryFieldOf, writeRepositoryField } from "./repository.ts";

const cwd = process.cwd();
// 仓库根在这里找一次：`repository.directory` 与日志里的相对路径都要它。
const root = await repoRootOf(cwd);
const repository = await repositoryFieldOf(root, cwd);
const plan = await planOf(cwd);

if (Object.keys(plan.entries).length > 0) {
  const artifacts = await buildPackage(cwd, plan);
  // bundle 包的行声明在 `src/dsh-bundle.ts` 里（`rows`）；读不到就是空清单。
/**
 * bundle 入口模块里的 `rows`（`import()` 回来的是外部形状）。
 * @param module - 模块面。
 * @returns 行声明。
 */
function bundleRowsOf(module: unknown): readonly BundleRow[] {
  const rows = propertyOf(module, "rows");
  return Array.isArray(rows) ? rows.filter(isBundleRow) : [];
}

/**
 * 判据：值是 bundle 行声明（有 `id` 与 `entry` 两格字符串）。
 * @param value - 候选值。
 * @returns 是不是行声明。
 */
function isBundleRow(value: unknown): value is BundleRow {
  return stringOf(value, "id") !== undefined && stringOf(value, "entry") !== undefined;
}
  const bundleSource = plan.bundleSource;
  const bundleRows: readonly BundleRow[] =
    plan.bundle === true && bundleSource !== undefined
      ? bundleRowsOf(await import(pathToFileURL(join(cwd, bundleSource)).href))
      : [];
  const entries =
    plan.client === undefined ? plan.entries : { ...plan.entries, client: plan.client.source };
  await writeBuildManifest(cwd, {
    entries,
    artifacts,
    ...(repository === undefined ? {} : { repository }),
    ...(plan.client === undefined ? {} : { clientEntry: "client" }),
    // bundle 包不出声明（dsh 行入口没有类型消费面）；其余包按入口聚合声明。
    declarationFiles: (entry) =>
      plan.bundle === true || entry === "client" ? [] : [entry + ".d.mts"],
    ...(plan.bundle === true ? { bundle: { rows: bundleRows } } : {}),
    hidden: plan.hidden,
    ...(plan.bin === undefined ? {} : { bin: plan.bin }),
  });
  process.stdout.write("built " + relative(root, cwd) + "\n");
} else {
  // 手写单文件包：不重建出口清单，只补 `repository`（值没变时一个字都不写）。
  await writeRepositoryField(cwd, repository);
}
