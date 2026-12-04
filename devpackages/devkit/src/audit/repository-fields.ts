// 发布包的 `repository` 是**生成物**（`devkit build` 从根清单派生并写回，见 `build/repository.ts`）。
// 这条判据只问一句：清单里的三件套是否仍等于「根清单的 url + 该包相对仓库根的路径」。
//
// **为什么要有它**：`build` 只在被跑到时改得回来。判据是另一条路——手工把 url 改错、或包换了目录但没重跑
// build，`just audit` 直接红，不用等人发布后从 npm 页面上发现。派生只有一份（`repositoryFieldFrom`），
// 判据不另写一套「该是什么」。
//
// **范围**：`packages/*/*`（与构建 / 发布同一份包列表，来自 {@link workspacePackages}）；`private: true` 的包
// 不判——它们不进 registry，`repository` 在那边不写也是对的。根清单没有 `repository.url` 时这条整体不判
// （没有真源就没有「该是什么」）。
import { readFile } from "node:fs/promises";
import { jsonRecordOf } from "../shape.ts";
import { join, relative } from "node:path";
import {
  isRepositoryField,
  repositoryFieldFrom,
  type RepositoryField,
} from "../build/repository.ts";
import { workspacePackages, type WorkspacePackage } from "../workspace/packages.ts";

/** 一处「清单里的 `repository` 不是它该有的值」。 */
export interface RepositoryViolation {
  /** 仓库相对目录（`/` 分隔）。 */
  readonly dir: string;
  /** 清单里现有的值（可能缺失 / 形状不对）。 */
  readonly actual: unknown;
  /** 该有的值。 */
  readonly expected: RepositoryField;
}

/**
 * 逐个发布包比一遍 `repository`。
 *
 * @param packages - 工作区包（目录 + 清单）。
 * @param root - 仓库根：目录取相对路径。
 * @param rootManifest - 根清单（`url` 的唯一真源）。
 * @returns 不一致的那些；根清单没有 `repository.url` 时为空（判不了）。
 */
export function findRepositoryViolations(
  packages: readonly WorkspacePackage[],
  root: string,
  rootManifest: Record<string, unknown>,
): RepositoryViolation[] {
  const violations: RepositoryViolation[] = [];
  for (const entry of packages) {
    if (entry.manifest["private"] === true) continue;
    const dir = relative(root, entry.dir).split("\\").join("/");
    const expected = repositoryFieldFrom(rootManifest, dir);
    if (expected === undefined) continue;
    const actual = entry.manifest["repository"];
    if (!isRepositoryField(actual, expected)) violations.push({ dir, actual, expected });
  }
  return violations;
}

/**
 * 扫一遍工作区发布包的 `repository`。
 *
 * @param root - 仓库根。
 * @returns 判了多少个包、以及不一致的那些。
 */
export async function scanRepositoryFields(root: string): Promise<{
  readonly packages: number;
  readonly violations: readonly RepositoryViolation[];
}> {
  const rootManifest = jsonRecordOf(
    await readFile(join(root, "package.json"), "utf8"),
    "根 package.json",
  );
  const packages = await workspacePackages(root);
  return {
    packages: packages.length,
    violations: findRepositoryViolations(packages, root, rootManifest),
  };
}
