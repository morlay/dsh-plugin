// 壳的**外部环境**：整份取登录 shell 的环境，覆盖 GUI 启动给的那份。
//
// macOS 从 Finder / Dock 启动的应用拿到的是 launchd 的最小环境：PATH 只有系统目录（没有 homebrew、
// 没有用户的 `~/.local/bin`），用户在 `~/.zshrc` 里 export 的凭证也读不到。桌面应用是用户环境的
// 延伸：宿主里跑的 pnpm / git / 终端、以及各 provider 的 key，都该与用户在自己的终端里看到的一致
// ——所以同名键**一律以登录 shell 为准**，不判断「缺不缺」：launchd 那份是系统默认值，不可信。
//
// 登录 shell 没给出的键保留（壳自己的部署变量、Electron 注入的键）。
//
// 唯一要守的是**日志**：环境里有大量凭证，日志只能打数量，不能打键名。
import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * 解析 `env -0` 的输出（以 NUL 分隔的 `KEY=VALUE`）。
 * @param output - 原始输出。
 * @returns 键值对。
 */
export function parseEnvDump(output: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const chunk of output.split("\0")) {
    if (chunk === "") continue;
    const at = chunk.indexOf("=");
    if (at <= 0) continue;
    env[chunk.slice(0, at)] = chunk.slice(at + 1);
  }
  return env;
}

/**
 * 默认 shell：**GUI 启动的进程没有 `SHELL`**（launchd 用户域也不设它），只看 `$SHELL` 会在桌面形态
 * 整段跳过 rc；真源是账号的登录 shell（`passwd` 里那一项，`os.userInfo().shell`）。
 * @returns shell 路径，或 `undefined`（账号也没配）。
 */
export function defaultShellPath(): string | undefined {
  const fromEnvironment = process.env.SHELL;
  if (fromEnvironment !== undefined && fromEnvironment !== "") return fromEnvironment;
  const fromAccount = userInfo().shell;
  return fromAccount === null || fromAccount === "" ? undefined : fromAccount;
}

/**
 * 读取登录 shell 的环境（失败即空：这一步是尽力而为，不该让壳起不来）。
 * @param shellPath - 登录 shell（缺省见 {@link defaultShellPath}）。
 * @returns 完整键值对。
 */
export async function loginShellEnv(
  shellPath = defaultShellPath(),
): Promise<Record<string, string>> {
  if (shellPath === undefined || shellPath === "") return {};
  try {
    // `-i` 读 rc 文件（homebrew 的 PATH 与用户 export 都在那里），`-l` 读 profile。零分隔避免值里带空格。
    const { stdout } = await execFileAsync(shellPath, ["-ilc", "env -0"], {
      maxBuffer: 8 * 1024 * 1024,
    });
    return parseEnvDump(stdout);
  } catch {
    return {};
  }
}

// 宿主 env 里不许出现的名字：Electron 读到它就不再支持 asar，而它会被宿主派生的**每个**子进程继承。
// 只钉这一个名字，**不是所有 `ELECTRON_*`**：`ELECTRON_RUN_AS_NODE` 是桌面部署故意透传的（`main.ts`
// 的 `DSH_PTC_ELECTRON_RUN_AS_NODE` 与 `vendor/patches/build-adaptation/source-loader.patch`），摘了 PTC 立刻坏。
const HOST_FORBIDDEN_ENV_NAMES: readonly string[] = ["ELECTRON_NO_ASAR"];

/** 已经装过守卫的那层 `process.env`：连调两次不再套一层 Proxy。 */
const guardedHostEnvs = new WeakSet<object>();

/**
 * 这个键名是不是禁用项。
 * @param key - 写入 / 定义的属性名。
 * @returns 是否必须被吞掉（Windows 的环境名大小写不敏感，判据与上游 `DSH_` 一致）。
 */
function isForbiddenEnvName(key: string | symbol): boolean {
  return typeof key === "string" && HOST_FORBIDDEN_ENV_NAMES.includes(key.toUpperCase());
}

/**
 * 把 {@link HOST_FORBIDDEN_ENV_NAMES} 挡在宿主 `process.env` 之外：已经中的毒先擦掉，之后任何写入都不落
 * 进真表（真表干净，子进程才拿不到——子进程的 env 是上游从 `process.env` 现取的）。
 *
 * 为什么必须动 `process.env` 本身、而不是各 spawn 点摘键：Windows Job runner 与 Linux scope helper 的
 * env 由上游内部 `childEnv()` 现取（`subprocess-local/src/runner-launch.ts:92-110` → `windows-job.ts:153` /
 * `linux-scope.ts:653,700`），spawn spec 的 `env` 到不了它们；而 runner 的 `argv[0]` 就是
 * `process.execPath`（桌面里＝应用本体）。逐点摘键会让症状变成「runner 起不来 / MODULE_NOT_FOUND」。
 *
 * 为什么是 Proxy：`Object.defineProperty(process.env, …)` 抛 `ERR_INVALID_OBJECT_DEFINE_PROPERTY`，
 * 装不了「不可写属性」那条路。
 *
 * 写入被**吞掉**（返回成功、真表不写）：投毒的插件不该因为这一格就激活失败。
 */
export function guardHostEnv(): void {
  const target = process.env;
  if (guardedHostEnvs.has(target)) return;
  for (const name of HOST_FORBIDDEN_ENV_NAMES) Reflect.deleteProperty(target, name);
  const guarded = new Proxy(target, {
    set(table, key, value) {
      if (isForbiddenEnvName(key)) return true;
      return Reflect.set(table, key, value);
    },
    defineProperty(table, key, descriptor) {
      if (isForbiddenEnvName(key)) return true;
      return Reflect.defineProperty(table, key, descriptor);
    },
  });
  guardedHostEnvs.add(guarded);
  process.env = guarded;
}

/**
 * 用登录 shell 的环境覆盖进程环境：同名键以登录 shell 为准，登录 shell 没给出的键保留。
 * @param target - 目标环境（`process.env`）。
 * @param source - 登录 shell 的环境。
 * @returns 值有变化的键（调用方只该用它计数，**不该把名字打进日志**）。
 */
export function inheritShellEnv(
  target: NodeJS.ProcessEnv,
  source: Readonly<Record<string, string>>,
): string[] {
  const changed: string[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (target[key] !== value) changed.push(key);
    target[key] = value;
  }
  return changed;
}
