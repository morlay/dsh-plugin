// 默认读面：`<AppEnv.dataDir>/sandbox.toml` 不存在时**创建**一份可用的默认规则。
//
// 判据不是「文件被写了」而是「写出来的东西真能用」：那份内容交给规则层要能解析出源部署那八条
// （`rw /tmp`、agent-browser、三个 XDG 可写、XDG 配置只读、mise 配方与私钥拒绝）。
// 空规则会让沙箱退化成「只有工作区可写」，症状是 agent-browser 起不来、缓存写不进去——
// 那正是这条要挡住的回归。
//
// **环境变量必须由本用例自己钉住**：默认文件按 `process.env` 落成本机具体路径（`defaults.ts` 的
// `defaultSandboxToml`），规则层再按同一份环境展开用户写的模板；而 `process.env` 是 worker 级共享的
// （`.spec.ts` 默认 `isolate: false`）。靠开发机恰好设了 XDG_* 而绿，就是并发下的 flake
// （全量跑时拿到过 `expected [] to include '/tmp'`）。
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxFile, SandboxRules, SandboxRulesDefault } from "@morlay/configurable-sandbox";
import { bootstrapApplication, Logger, type App } from "@morlay/zephyr";
import { AppEnv } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { SandboxFileDefault } from "../sandbox-file.service.ts";
import { defaultSandboxToml } from "../defaults.ts";
import { propertyOf } from "../shape.ts";
import { RecordingLogger } from "./support/recording-logger.ts";

/**
 * 装配里的记录型日志替身（`RecordingLogger` 是这份装配的 `Logger` 提供者）。
 * @param app - 装配结果。
 * @returns 替身。
 * @throws `Logger` 不是记录型替身（用例的前提不成立）。
 */
function recordingLoggerOf(app: App): RecordingLogger {
  const logger = app.get(Logger);
  return isRecordingLogger(logger) ? logger : rejectRecordingLogger();
}

/**
 * 判据：值是记录型日志替身（`warns` 是它真正被读的那一格）。
 * @param value - 候选值。
 * @returns 能不能当替身用。
 */
function isRecordingLogger(value: unknown): value is RecordingLogger {
  return Array.isArray(propertyOf(value, "warns"));
}

/**
 * 上面那条判据不成立时的出口。
 * @returns 永不返回。
 * @throws 恒抛。
 */
function rejectRecordingLogger(): never {
  throw new TypeError("[spec] Logger 不是 RecordingLogger");
}
/** 默认文件会读的那五个变量：本用例给哪几个值、删哪几个，都在这里说清。 */
const ENV_NAMES = [
  "HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "XDG_DATA_HOME",
  "XDG_CONFIG_HOME",
] as const;

/** 开发机的五个变量都在（XDG 用显式值）。 */
const ENV_FULL: Readonly<Record<string, string>> = {
  HOME: "/env/home",
  XDG_CACHE_HOME: "/env/cache",
  XDG_STATE_HOME: "/env/state",
  XDG_DATA_HOME: "/env/data",
  XDG_CONFIG_HOME: "/env/config",
};

/**
 * 在钉住的一组环境变量下跑 `work`，跑完逐字还原（原本没有的变量还原成「删掉」）。
 * @param values - 要设的值；`undefined` 表示删掉这个变量。
 * @param work - 待执行的动作（装配 + 读规则都在里面）。
 * @returns 动作的结果。
 */
async function withEnv<T>(
  values: Readonly<Record<string, string | undefined>>,
  work: () => Promise<T>,
): Promise<T> {
  const names = [...new Set([...ENV_NAMES, ...Object.keys(values)])];
  const previous = new Map<string, string | undefined>(
    names.map((name) => [name, process.env[name]]),
  );
  for (const name of names) {
    const value = values[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await work();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** 一个空的数据根（用例不依赖开发机上的配置）：`AppEnv.dataDir` 指到它。 */
async function emptyHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "sandbox-home-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  return home;
}

/** 装「读面 + 规则面」两行（带 warn 留痕的日志替身）。 */
async function boot(home: string) {
  return bootstrapApplication({
    providers: [
      { provide: AppEnv, useValue: createTestingAppEnv({ root: home }) },
      { provide: Logger, useFactory: () => new RecordingLogger() },
      SandboxFileDefault,
      SandboxRulesDefault,
    ],
    timeoutMs: 5_000,
  });
}

describe("默认 sandbox.toml", () => {
  test("文件不存在时创建：路径是本机具体值，规则一条不少、没有 warn", async () => {
    const home = await emptyHome();
    const app = await withEnv(ENV_FULL, () => boot(home));
    try {
      const file = app.get(SandboxFile);
      const expected = defaultSandboxToml(ENV_FULL);

      // 判据一：落点就是数据根下那一份（`SandboxFile.path` 的唯一来源是 `AppEnv.dataDir`）。
      expect(file.path).toBe(join(home, "sandbox.toml"));

      // 判据二：**文件真的被创建了**，内容就是按本机环境算出来的那一份。只断言规则源含 `/tmp`
      // 分不清「没读到文件（读面兜底返回内置文本）」与「文件在但解析空」——两件事症状相同、坏处不同。
      expect(expected.skipped).toEqual([]);
      expect(await readFile(file.path, "utf8")).toBe(expected.text);
      expect(await file.read()).toBe(expected.text);
      // 判据三：**写出去的文本里没有模板**——模板要靠规则层展开，缺变量就整份作废。
      expect(expected.text).not.toContain("{{");

      // 判据四：一条 warn 都没有。退化路径（读不到 / 坏 TOML / 字段不认识 / 条目展开失败）都只留一条 warn，
      // 规则源随即是空的。
      expect(recordingLoggerOf(app).warns).toEqual([]);

      // 判据五：八条规则逐条落成规则源（环境已钉住，可以精确比）。
      const source = app.get(SandboxRules).source();
      expect(source.allowWrite).toEqual([
        "/tmp",
        "/env/home/.agent-browser",
        "/env/cache",
        "/env/state",
        "/env/data",
      ]);
      expect(source.readOnly).toEqual(["/env/config"]);
      expect(source.deny).toEqual(["mise.*.toml", "**/*.pem"]);
    } finally {
      await app.dispose().catch(() => {});
    }
  });

  test("XDG_* 全未设（只留 HOME）：按 XDG 惯例回退，规则照样一条不少", async () => {
    // 真机形态：普通 macOS 与 `apps/dsh` 的容器都没有 XDG_*。写出去的必须是回退后的具体路径。
    const home = await emptyHome();
    const onlyHome = { HOME: "/env/home" };
    const app = await withEnv(
      {
        HOME: onlyHome.HOME,
        XDG_CACHE_HOME: undefined,
        XDG_STATE_HOME: undefined,
        XDG_DATA_HOME: undefined,
        XDG_CONFIG_HOME: undefined,
      },
      () => boot(home),
    );
    try {
      const written = await readFile(app.get(SandboxFile).path, "utf8");
      expect(written).not.toContain("{{");

      const source = app.get(SandboxRules).source();
      expect(source.allowWrite).toEqual([
        "/tmp",
        "/env/home/.agent-browser",
        "/env/home/.cache",
        "/env/home/.local/state",
        "/env/home/.local/share",
      ]);
      expect(source.readOnly).toEqual(["/env/home/.config"]);
      expect(source.deny).toEqual(["mise.*.toml", "**/*.pem"]);
      // 回退不是退化：一条 warn 都不该有。
      expect(recordingLoggerOf(app).warns).toEqual([]);
    } finally {
      await app.dispose().catch(() => {});
    }
  });

  test("HOME 也没有：跳过依赖它的条目并 warn 一条，剩下的规则照样生效（不是空规则）", async () => {
    const home = await emptyHome();
    const app = await withEnv(
      {
        HOME: undefined,
        XDG_CACHE_HOME: "/env/cache",
        XDG_STATE_HOME: undefined,
        XDG_DATA_HOME: undefined,
        XDG_CONFIG_HOME: undefined,
      },
      () => boot(home),
    );
    try {
      const written = await readFile(app.get(SandboxFile).path, "utf8");
      // 不留依赖 `HOME` 的模板：写不出来的那几行就是没有。
      expect(written).not.toContain("{{");

      const source = app.get(SandboxRules).source();
      expect(source.allowWrite).toEqual(["/tmp", "/env/cache"]);
      expect(source.readOnly).toEqual([]);
      expect(source.deny).toEqual(["mise.*.toml", "**/*.pem"]);

      // 关键：**恰好一条** warn，且点名缺了哪些变量——不静默、也不刷屏。
      const warns = recordingLoggerOf(app).warns;
      expect(warns).toHaveLength(1);
      for (const name of ["HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME"]) {
        expect(warns[0]).toContain(name);
      }
      // 而且规则源非空：静默退化成「只有工作区可写」才是这条要挡的。
      expect(source.allowWrite.length).toBeGreaterThan(0);
    } finally {
      await app.dispose().catch(() => {});
    }
  });

  test("文件已存在时不动它（用户改过的不覆盖）", async () => {
    const home = await emptyHome();
    const path = join(home, "sandbox.toml");
    const mine = 'access = """\nrw /only-this\n"""\n';
    await (await import("node:fs/promises")).writeFile(path, mine, "utf8");
    const app = await withEnv(ENV_FULL, () => boot(home));
    try {
      const source = app.get(SandboxRules).source();
      expect(source.allowWrite).toEqual(["/only-this"]);
      expect(await readFile(path, "utf8")).toBe(mine);
    } finally {
      await app.dispose().catch(() => {});
    }
  });
});