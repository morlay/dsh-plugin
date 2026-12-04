// **catalog 归属判据**：`pnpm-workspace.yaml` 的 `catalog` 只该管**外部 registry 的包**。
//
// 为什么：catalog 解决的是「同一依赖在多个包里要对齐版本」（`react` / `oxlint` / `pg` 这些）。
// workspace 内的包版本由仓库本身决定（`workspace:^` / `workspace:~` 会跟随本地那份），把它放进 catalog
// 等于给它的版本开了第二个 home：上游同步改版本时 catalog 里那行不会跟着变，而 `workspace:^` 会。
//
// 判据：catalog 的键里出现任何 **workspace 内的包名** → 红。

/** 一处违规：catalog 里出现了 workspace 内的包。 */
export interface CatalogOwnershipViolation {
  /** catalog 里的键（包名）。 */
  readonly name: string;
  /** 该包在仓库里的目录（相对仓库根）。 */
  readonly dir: string;
}

/**
 * catalog 里不该出现的包：workspace 内已有的那些。
 *
 * 判定是**纯集合运算**：catalog 的键 ∩ workspace 的包名。不按前缀猜（`@deepseek-ai/` 里有 vendor 包，
 * 也有从 registry 装的外部包），只认「这个包名在本仓的 workspace 里存在」这一条事实。
 * @param catalog - `pnpm-workspace.yaml` 的 `catalog` 键（包名 → 版本范围）。
 * @param workspacePackages - workspace 内的包（包名 → 相对仓库根的目录）。
 * @returns 违规清单（按键名排序）。
 */
export function catalogOwnershipViolationsOf(
  catalog: Readonly<Record<string, string>>,
  workspacePackages: ReadonlyMap<string, string>,
): CatalogOwnershipViolation[] {
  const violations: CatalogOwnershipViolation[] = [];
  for (const name of Object.keys(catalog)) {
    const dir = workspacePackages.get(name);
    if (dir === undefined) continue;
    violations.push({ name, dir });
  }
  return violations.sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * 从 `pnpm-workspace.yaml` 的文本里取 `catalog` 段（包名 → 版本范围）。
 *
 * 只取 `catalog:` 下、缩进一层的 `名字: 值` 行；`overrides` / `packages` 等其它顶层段不碰。
 * 不引 YAML 解析器：这一段的结构稳定且极简，多一个依赖不值得。
 * @param source - `pnpm-workspace.yaml` 的全文。
 * @returns 包名 → 版本范围。
 */
export function catalogOf(source: string): Record<string, string> {
  const catalog: Record<string, string> = {};
  let inside = false;
  for (const line of source.split("\n")) {
    // 顶格且不是注释的行是**顶层键**（`catalog:` / `overrides:` / `packages:` …）。
    const topLevel = /^([A-Za-z][\w-]*):\s*$/u.exec(line);
    if (topLevel !== null) {
      inside = topLevel[1] === "catalog";
      continue;
    }
    if (!inside) continue;
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const entry = /^\s+["']?([^"':\s]+)["']?:\s*(.+)$/u.exec(line);
    if (entry === null) continue;
    const name = entry[1];
    const range = entry[2];
    if (name === undefined || range === undefined) continue;
    catalog[name] = range.trim();
  }
  return catalog;
}