// **`server/` 只该在「这个包有 endpoint 面」时存在**（用户判据）。
//
// 与 `zephyr-agent/server-face-only` 是两件事：
//   - 那条判 **`server/` 里的内容性质**（只许端点实现与 API 注册行）；
//   - 这条判 **`server/` 这个目录该不该存在**。
//
// 语义：`server/` 是「端点契约的服务端实现那一面」——**没有端点契约就没有它**。
// 反向不判：有 `endpoint/` 没 `server/` 是正常的（端点实现可能还没写）。
//
// 为什么做成 audit 判据而不是 lint 规则：这条要判「**同包有没有 `src/endpoint/` 目录**」，
// 那是跨文件信息。lint 规则按文件跑，虽然能用 `fs.existsSync` 探同包目录，但每个文件都要探一次、
// 且报错会重复 N 次（一个包里每个 `.ts` 报一遍）。audit 在包级扫一次，天然合适。
import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** 一处违规。 */
export interface ServerWithoutEndpointViolation {
  /** 仓库相对路径（那个包的 `src/server/` 目录）。 */
  readonly directory: string;
  /** 该目录下的文件（排序，报错文案里列给读者看它们该搬去哪）。 */
  readonly files: readonly string[];
}

/**
 * 找「有 `src/server/` 但没有 `src/endpoint/`」的包。
 * @param repoRoot - 仓库根。
 * @param layers - 要扫的层（`agent` / `agent-ex`）。
 * @returns 违规列表（按目录排序）。
 */
export async function findServerWithoutEndpoint(
  repoRoot: string,
  layers: readonly string[] = ["agent", "agent-ex"],
): Promise<ServerWithoutEndpointViolation[]> {
  const violations: ServerWithoutEndpointViolation[] = [];
  for (const layer of layers) {
    const layerDir = join(repoRoot, "packages", layer);
    for (const entry of await readdir(layerDir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const serverDir = join(layerDir, entry.name, "src", "server");
      const serverFiles = await readdir(serverDir).catch(() => undefined);
      if (serverFiles === undefined) continue;
      const endpointFiles = await readdir(join(layerDir, entry.name, "src", "endpoint")).catch(
        () => undefined,
      );
      if (endpointFiles !== undefined) continue;
      violations.push({
        directory: "packages/" + layer + "/" + entry.name + "/src/server",
        files: serverFiles.filter((name) => name.endsWith(".ts")).sort(),
      });
    }
  }
  return violations.sort((left, right) => left.directory.localeCompare(right.directory));
}
