// 默认读面：`<AppEnv.dataDir>/sandbox.toml` 不存在时**创建**一份可用的默认规则。
//
// 判据不是「文件被写了」而是「写出来的东西真能用」：那份内容交给规则层要能解析出源部署那八条
// （`rw /tmp`、agent-browser、三个 XDG 可写、XDG 配置只读、mise 配方与私钥拒绝）。
// 空规则会让沙箱退化成「只有工作区可写」，症状是 agent-browser 起不来、缓存写不进去——
// 那正是这条要挡住的回归。
//
// **环境变量必须由本用例自己钉住**：默认文件的条目里有 `{{ env.HOME }}` / `{{ env.XDG_* }}` 模板，
// 规则层按 `process.env` 展开（`rules.ts` 的 `expandEnvTemplates`，缺一个就整份退化、只 warn），
// 而 `process.env` 是 worker 级共享的（`.spec.ts` 默认 `isolate: false`）。靠开发机恰好设了 XDG_*
// 而绿，就是并发下的 flake：全量跑时拿到的是空规则源（`expected [] to include '/tmp'`）。
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxFile, SandboxRules, SandboxRulesDefault } from "@morlay/configurable-sandbox";
import { bootstrapApplication, Injectable, Logger } from "@morlay/zephyr";
import { AppEnv } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { SandboxFileDefault } from "../sandbox-file.service.ts";
import { DEFAULT_SANDBOX_TOML } from "../defaults.ts";

/** 日志替身：告警留痕。**一条 warn 就是「这份配置没生效」**，本用例的判据之一。 */
@Injectable()
class RecordingLogger extends Logger {
  readonly warns: string[] = [];

  error(): void {}

  warn(...args: unknown[]): void {
    this.warns.push(args.map(String).join(" "));
  }

  info(): void {}

  debug(): void {}
}

/** 默认文件里那些模板要的变量：本用例自己给值，不读进程环境。 */
const TEMPLATE_ENV = {
  HOME: "/env/home",
  XDG_CACHE_HOME: "/env/cache",
  XDG_STATE_HOME: "/env/state",
  XDG_DATA_HOME: "/env/data",
  XDG_CONFIG_HOME: "/env/config",
} as const;

/**
 * 在钉住的一组环境变量下跑 `work`，跑完逐字还原（原本没有的变量还原成「删掉」）。
 * @param work - 待执行的动作（装配 + 读规则都在里面）。
 * @returns 动作的结果。
 */
async function withTemplateEnv<T>(work: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>(
    Object.keys(TEMPLATE_ENV).map((name) => [name, process.env[name]]),
  );
  for (const [name, value] of Object.entries(TEMPLATE_ENV)) process.env[name] = value;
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

describe("默认 sandbox.toml", () => {
  test("文件不存在时创建，内容能解析出源部署那八条规则", async () => {
    const home = await emptyHome();
    const app = await withTemplateEnv(async () =>
      bootstrapApplication({
        providers: [
          { provide: AppEnv, useValue: createTestingAppEnv({ root: home }) },
          { provide: Logger, useFactory: () => new RecordingLogger() },
          SandboxFileDefault,
          SandboxRulesDefault,
        ],
        timeoutMs: 5_000,
      }),
    );
    try {
      const file = app.get(SandboxFile);

      // 判据一：落点就是数据根下那一份（`SandboxFile.path` 的唯一来源是 `AppEnv.dataDir`）。
      expect(file.path).toBe(join(home, "sandbox.toml"));

      // 判据二：**文件真的被创建了**。只断言规则源含 `/tmp` 分不清「没读到文件（读面兜底返回内置文本）」
      // 与「文件在但解析空」——这两件事的症状都是空规则，但坏的位置完全不同。
      expect(await readFile(file.path, "utf8")).toBe(DEFAULT_SANDBOX_TOML);
      expect(await file.read()).toBe(DEFAULT_SANDBOX_TOML);

      // 判据三：一条 warn 都没有。退化路径（读不到 / 坏 TOML / 字段不认识 / 条目展开失败）都只留一条 warn，
      // 规则源随即是空的——所以「全绿」必须包含「没走过退化路径」。
      expect((app.get(Logger) as RecordingLogger).warns).toEqual([]);

      // 判据四：八条规则逐条落成规则源（环境变量已钉住，可以精确比）。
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

  test("文件已存在时不动它（用户改过的不覆盖）", async () => {
    const home = await emptyHome();
    const path = join(home, "sandbox.toml");
    const mine = 'access = """\nrw /only-this\n"""\n';
    await (await import("node:fs/promises")).writeFile(path, mine, "utf8");
    const app = await bootstrapApplication({
      providers: [
        { provide: AppEnv, useValue: createTestingAppEnv({ root: home }) },
        SandboxFileDefault,
        SandboxRulesDefault,
      ],
      timeoutMs: 5_000,
    });
    try {
      const source = app.get(SandboxRules).source();
      expect(source.allowWrite).toEqual(["/only-this"]);
      expect(await readFile(path, "utf8")).toBe(mine);
    } finally {
      await app.dispose().catch(() => {});
    }
  });
});
