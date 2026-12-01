// 目录名 = 包名去 scope：`packages/<family>/<pkg>` 的末级目录名必须等于包名去掉 scope 的那一段。
//
// **为什么是工具**：这条已经漂过一次——`packages/dsh-bundle/session-mode` 里装的是
// `@morlay/dsh-session-mode-profile`，于是跨包引用要记两套名字，而错的那一套不会报错：死链、
// allowlist、注释全都静默指着不存在的目录。规则只有一句，靠人记一定还会漂。
//
// **范围**：`packages/*/*`（与构建 / 发布同一份包列表，来自 {@link workspacePackages}）。
// `apps/**` 与 `devpackages/**` 不判：那里目录名是**角色名**（`zephyr-custom` / `dsh` / `devkit`），
// 包名自带自己的前缀。
import { relative } from "node:path";
import { workspacePackages, type WorkspacePackage } from "../workspace/packages.ts";

/** 一处「目录名与包名不一致」。 */
export interface PackageDirViolation {
  /** 仓库相对目录（`/` 分隔）。 */
  readonly dir: string;
  /** 该目录清单里的包名。 */
  readonly pkg: string;
  /** 按规则该用的目录名。 */
  readonly expected: string;
}

/**
 * 包名去掉 scope 的那一段。
 * @param pkg - 包名（`@morlay/dsh-session-mode-profile`）。
 * @returns 目录该用的名字（`dsh-session-mode-profile`）。
 */
export function dirNameOf(pkg: string): string {
  const slash = pkg.lastIndexOf("/");
  return slash === -1 ? pkg : pkg.slice(slash + 1);
}

/**
 * 逐包比一遍目录名与包名。
 * @param packages - 工作区包（目录 + 清单）。
 * @param root - 仓库根：目录报成相对路径。
 * @returns 不一致的那些。
 */
export function findPackageDirViolations(
  packages: readonly WorkspacePackage[],
  root: string,
): PackageDirViolation[] {
  const violations: PackageDirViolation[] = [];
  for (const entry of packages) {
    const pkg = entry.manifest["name"];
    if (typeof pkg !== "string") continue;
    const dir = relative(root, entry.dir).split("\\").join("/");
    const expected = dirNameOf(pkg);
    const actual = dir.slice(dir.lastIndexOf("/") + 1);
    if (actual !== expected) violations.push({ dir, pkg, expected });
  }
  return violations;
}

/**
 * 扫一遍工作区的包目录。
 * @param root - 仓库根。
 * @returns 判了多少个包、以及不一致的那些。
 */
export async function scanPackageDirs(
  root: string,
): Promise<{ readonly packages: number; readonly violations: readonly PackageDirViolation[] }> {
  const packages = await workspacePackages(root);
  return { packages: packages.length, violations: findPackageDirViolations(packages, root) };
}
