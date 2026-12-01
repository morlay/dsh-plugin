// 默认的 `<AppEnv.dataDir>/sandbox.toml`：文件不存在时写这一份，用户照着改。
//
// 内容与源部署（`@morlay/sandbox-profile` 的 patch）**逐条一致**——那些条目是「本机真跑得起来」的
// 最小集合：临时目录可写、agent-browser 与 XDG 的缓存/状态/数据可写、XDG 配置只读、
// mise 配方与私钥一律拒绝。空规则（一条都不给）会让沙箱退化成「只有工作区可写」，
// 症状是 agent-browser 起不来、`XDG_CACHE_HOME` 写不进去。
//
// **与源部署那一份的唯一差别：写出去的是本机具体路径，不带 `{{ env.* }}` 模板。**
// 模板由规则层按 `process.env` 展开，而 `expandEnvTemplates` 对未设/空值是 fail-loud——整份 `access`
// 作废、只剩一条 warn。这份文件是**我们代用户写的**，不该依赖恰好存在的变量：普通 macOS 与
// `apps/dsh` 的容器都没有 `XDG_*`，那样写出去的默认配置一装就整份不生效，正好落回上面那个症状。
// 用户自己在文件里写模板时语义不变（那是他的选择，缺变量就整份退化 + warn）。
//
// `XDG_*` 按 XDG 惯例回退：变量有非空值就用它，否则 `~/.cache` / `~/.local/state` /
// `~/.local/share` / `~/.config`。`HOME` 也没有时，依赖它的那几行**写不出来**：跳过它们并让调用方 warn，
// 既不产出空规则，也不留依赖 `HOME` 的模板。
import { join } from "node:path";

/** XDG 目录在变量缺失时的回退（XDG Base Directory 的惯例路径，相对用户主目录）。 */
const XDG_FALLBACKS = {
  XDG_CACHE_HOME: [".cache"],
  XDG_STATE_HOME: [".local", "state"],
  XDG_DATA_HOME: [".local", "share"],
  XDG_CONFIG_HOME: [".config"],
} as const;

/** 一条默认规则的路径来源之一。 */
type XdgName = keyof typeof XDG_FALLBACKS;

/**
 * 环境变量的非空值（XDG 惯例：空串等于未设）。
 * @param env - 进程环境。
 * @param name - 变量名。
 * @returns 非空值，或 `undefined`。
 */
function valueOf(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  return value === undefined || value.length === 0 ? undefined : value;
}

/** 首次写盘用的默认规则。 */
export interface DefaultSandboxToml {
  /** 落盘的文本（`access` 里是具体路径，没有模板）。 */
  readonly text: string;
  /** 因为没有对应环境变量而跳过的条目（变量名，按条目顺序）：调用方据此 warn。 */
  readonly skipped: readonly string[];
}

/**
 * 造首次写盘用的默认规则：用户目录与 XDG 目录在这里就落成本机具体路径。
 * @param env - 进程环境（用户目录与 XDG 目录的唯一来源）。
 * @returns 文本与跳过的条目。
 */
export function defaultSandboxToml(env: NodeJS.ProcessEnv): DefaultSandboxToml {
  const home = valueOf(env, "HOME");
  const skipped: string[] = [];

  /** 一个 XDG 目录：显式值优先，否则按惯例回退到 `home` 下。 */
  const userDirOf = (name: XdgName): string | undefined => {
    const explicit = valueOf(env, name);
    if (explicit !== undefined) return explicit;
    if (home === undefined) {
      skipped.push(name);
      return undefined;
    }
    return join(home, ...XDG_FALLBACKS[name]);
  };

  const lines: string[] = ["rw /tmp"];
  if (home === undefined) skipped.push("HOME");
  else lines.push(`rw ${join(home, ".agent-browser")}`);
  const cache = userDirOf("XDG_CACHE_HOME");
  const state = userDirOf("XDG_STATE_HOME");
  const data = userDirOf("XDG_DATA_HOME");
  const config = userDirOf("XDG_CONFIG_HOME");
  if (cache !== undefined) lines.push(`rw ${cache}`);
  if (state !== undefined) lines.push(`rw ${state}`);
  if (data !== undefined) lines.push(`rw ${data}`);
  if (config !== undefined) lines.push(`r- ${config}`);
  lines.push("-- mise.*.toml", "-- **/*.pem");

  return { text: renderSandboxToml(lines), skipped };
}

/**
 * 把条目行拼成整份 `sandbox.toml`（块标量一行一条；尾部换行固定）。
 * @param lines - `access` 的条目行。
 * @returns 文本。
 */
function renderSandboxToml(lines: readonly string[]): string {
  return [
    "",
    "# 本机可写：临时目录（构建工具、npm、各种 tmp）",
    'access = """',
    ...lines,
    '"""',
    "",
    "# runner 探测超时（毫秒）：平台自带的链选不出可用 runner 时的兜底上限。",
    "probeTimeoutMs = 5000",
    "",
    "# 覆盖写差异的单侧字节上限（10 MiB）。",
    "diffBasisMaxBytes = 10485760",
    "",
  ].join("\n");
}
