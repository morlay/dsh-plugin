// 发布包的 `repository` 由**根清单**派生，不手写三件套：
//   `type`：根清单的 `repository.type`（缺省 `git`）
//   `url`：根清单的 `repository.url` —— 仓库改名只有这一处真源
//   `directory`：该包相对仓库根的路径 —— npm 页面靠它直达子目录
//
// **为什么是工具**：上一次仓库改名（`morlay/dsh-plugin` → `morlay/zephyr`）是手工改 9 份清单的 `url`，
// 漏一个就有个包在 npm 上指向错仓库；而这 9 份全都缺 `directory`——手工补时最容易漏的正是它
// （少一位不报错，只是 npm 页面上少了那条直达子目录的链接）。
//
// 只写发布包：`private: true` 不进 registry，`repository` 在那里是死字段（与 `publishConfig` 同口径）。
// 幂等：算出来的值与清单里现有的值相同就不碰文件，否则每次 build 都把清单弄脏。
import { readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

/** 一个发布包要写的 `repository`。 */
export interface RepositoryField {
  readonly type: string;
  readonly url: string;
  /** 相对仓库根的目录（`/` 分隔，npm 页面的子目录直达靠它）。 */
  readonly directory: string;
}

/**
 * 从根清单与仓库相对目录算出该包的 `repository`（纯函数：构建写回与 `devkit audit` 的判据共用这一份派生）。
 *
 * @param rootManifest - 根 `package.json` 的内容。
 * @param directory - 该包相对仓库根的目录（`/` 分隔）。
 * @returns 三件套；根清单没有 `repository.url` 时 `undefined`（不写，清单原值留着）。
 */
export function repositoryFieldFrom(
  rootManifest: Record<string, unknown>,
  directory: string,
): RepositoryField | undefined {
  const repository = rootManifest["repository"];
  if (typeof repository !== "object" || repository === null) return undefined;
  const fields = repository as Record<string, unknown>;
  const url = fields["url"];
  if (typeof url !== "string" || url.trim() === "") return undefined;
  const type = fields["type"];
  return {
    type: typeof type === "string" && type !== "" ? type : "git",
    url,
    directory,
  };
}

/**
 * 从仓库根读根清单，算某个包的 `repository`。
 *
 * @param root - 仓库根（`pnpm-workspace.yaml` 所在处，由调用方给：本模块不自己向上找根）。
 * @param cwd - 包目录。
 * @returns 三件套；根清单没有 `repository.url` 时 `undefined`（不写，清单原值留着）。
 */
export async function repositoryFieldOf(
  root: string,
  cwd: string,
): Promise<RepositoryField | undefined> {
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as Record<
    string,
    unknown
  >;
  return repositoryFieldFrom(manifest, relative(root, cwd).split("\\").join("/"));
}

/**
 * 清单里的 `repository` 是否已经是该写的值：**逐字段**比（键序不同不算差异，多出来的键不管）。
 * 写回的幂等判据与 `devkit audit` 的判据共用它——两处口径不同的话，判据会把刚写过的清单判红。
 *
 * @param actual - 清单里现有的 `repository`（可能缺失、可能是别的形状）。
 * @param expected - 派生值。
 */
export function isRepositoryField(actual: unknown, expected: RepositoryField): boolean {
  if (typeof actual !== "object" || actual === null) return false;
  const fields = actual as Record<string, unknown>;
  return (
    fields["type"] === expected.type &&
    fields["url"] === expected.url &&
    fields["directory"] === expected.directory
  );
}

/**
 * 只把 `repository` 写回清单：给**不跑构建**的包用（手写单文件包：`@morlay/dsh-oxc-node`；
 * 数据包走 `writePackageManifest` 的 `repository` 选项）。
 *
 * 判「要不要落盘」用的是**字段值**而不是整份文本：清单的其它部分（缩进、键序）不会因为这一步被重排，
 * 值已经对了就一个字都不写。
 *
 * @param cwd - 包目录。
 * @param repository - 由 {@link repositoryFieldOf} 算出来的值；`undefined` 时什么都不做。
 */
export async function writeRepositoryField(
  cwd: string,
  repository: RepositoryField | undefined,
): Promise<void> {
  if (repository === undefined) return;
  const path = join(cwd, "package.json");
  const manifest = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  if (manifest["private"] === true) return;
  if (isRepositoryField(manifest["repository"], repository)) return;
  manifest["repository"] = repository;
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
}
