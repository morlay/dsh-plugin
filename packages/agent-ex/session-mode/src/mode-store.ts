// 模式配置的持久化：用户自己的模式定义落在 `<AppEnv.dataDir>/modes/<id>.toml`，`config.modes` 只是默认模板。
// 读的时候用户文件覆盖同 id 的模板；写的时候只动用户文件。
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseToml, stringifyToml } from "@morlay/zephyr-app";

// 数据根由**调用方**给（`AppEnv.dataDir`）：这一层是模块级函数，没有 `this` 可注入，
// 而「数据根从哪来」是部署事实，不该在这里再读一次进程环境。
function modesDir(root: string): string {
  return join(root, "modes");
}

// 用户改过的模式：id → 覆盖模板的那份定义。坏文件按"没有"处理（模板继续生效）。
export async function loadModeOverrides(
  root: string,
): Promise<Record<string, Record<string, unknown>>> {
  const dir = modesDir(root);
  const entries = await readdir(dir).catch(() => [] as string[]);
  const overrides: Record<string, Record<string, unknown>> = {};
  for (const name of entries) {
    if (!name.endsWith(".toml")) continue;
    const text = await readFile(join(dir, name), "utf8").catch(() => undefined);
    if (text === undefined) continue;
    try {
      overrides[name.slice(0, -".toml".length)] = parseToml(text);
    } catch {
      // 坏文件不阻断启动：同 id 继续用模板。
    }
  }
  return overrides;
}

export async function writeMode(
  root: string,
  id: string,
  value: Record<string, unknown>,
): Promise<void> {
  const dir = modesDir(root);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${id}.toml`), stringifyToml(value), "utf8");
}

export async function removeMode(root: string, id: string): Promise<void> {
  await rm(join(modesDir(root), `${id}.toml`), { force: true });
}
