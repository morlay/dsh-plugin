import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { promisify } from "node:util";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { vi } from "vitest";
import { propertyOf } from "../shape.ts";
import {
  defaultShellPath,
  guardHostEnv,
  inheritShellEnv,
  loginShellEnv,
  parseEnvDump,
} from "../shell-env.ts";

const execFileAsync = promisify(execFile);

/** 真子进程只回报两件事：`undefined` 记成 null，好把「没这个键」与「空串」分开。 */
const PROBE =
  'console.log(JSON.stringify({noAsar: process.env.ELECTRON_NO_ASAR === undefined ? null : process.env.ELECTRON_NO_ASAR, runAsNode: process.env.ELECTRON_RUN_AS_NODE === undefined ? null : process.env.ELECTRON_RUN_AS_NODE}))';

/** 子进程看到的两个键。 */
interface ProbeResult {
  readonly noAsar: string | null;
  readonly runAsNode: string | null;
}

/**
 * 子进程打印的那行 JSON → `ProbeResult`（两格都是「字符串或 null」）。
 * @param value - `JSON.parse` 的结果。
 * @returns 结果。
 * @throws 形状不对（探针脚本改了）。
 */
function probeResultOf(value: unknown): ProbeResult {
  const noAsar = propertyOf(value, "noAsar");
  const runAsNode = propertyOf(value, "runAsNode");
  if (!isNullableString(noAsar) || !isNullableString(runAsNode)) {
    throw new TypeError("[spec] 探针输出缺 noAsar / runAsNode");
  }
  return { noAsar, runAsNode };
}

/**
 * 判据：值是字符串或 `null`。
 * @param value - 候选值。
 * @returns 成立与否。
 */
function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/**
 * 起一个真子进程读它的 env。
 * @param env - 显式递下去的 env；不给就让它继承本进程的真环境（宿主派生进程走的就是这条路）。
 * @returns 子进程看到的两个键。
 */
async function probe(env?: NodeJS.ProcessEnv): Promise<ProbeResult> {
  const options = env === undefined ? {} : { env };
  const { stdout } = await execFileAsync(process.execPath, ["-e", PROBE], options);
  return probeResultOf(JSON.parse(stdout));
}

/** 这些用例会写到的名字：跑完逐个复原。 */
const TOUCHED_ENV_NAMES = ["ELECTRON_NO_ASAR", "ELECTRON_RUN_AS_NODE", "DSH_PTC_ELECTRON_RUN_AS_NODE"] as const;

/**
 * 装守卫会换掉 `process.env` 本身：用例自己把真表复原（`isolate: false`，同一个 worker 共享进程状态）。
 * @param body - 用例主体。
 */
async function withGuardedEnv(body: () => Promise<void>): Promise<void> {
  const original = process.env;
  const before = TOUCHED_ENV_NAMES.map((name) => [name, original[name]] as const);
  try {
    await body();
  } finally {
    process.env = original;
    for (const [name, value] of before) {
      if (value === undefined) delete original[name];
      else original[name] = value;
    }
  }
}

describe("登录 shell 环境（整份继承）", () => {
  test("解析 env -0（NUL 分隔，值里可以有空格）", () => {
    expect(parseEnvDump("PATH=/usr/bin:/bin\0GREETING=hello world\0EMPTY=\0")).toEqual({
      PATH: "/usr/bin:/bin",
      GREETING: "hello world",
      EMPTY: "",
    });
  });

  test("同名键一律以登录 shell 为准（launchd 那份是系统默认值，不可信）", () => {
    const target: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin", SHELL: "/bin/sh" };
    inheritShellEnv(target, { PATH: "/opt/homebrew/bin:/usr/bin:/bin", SHELL: "/bin/zsh" });
    expect(target).toEqual({ PATH: "/opt/homebrew/bin:/usr/bin:/bin", SHELL: "/bin/zsh" });
  });

  test("rc 里 export 的凭证整份继承", () => {
    const target: NodeJS.ProcessEnv = {};
    inheritShellEnv(target, { DEEPSEEK_API_KEY: "sk-xxx" });
    expect(target).toEqual({ DEEPSEEK_API_KEY: "sk-xxx" });
  });

  test("登录 shell 没给出的键保留（壳的部署变量、Electron 注入的键）", () => {
    const target: NodeJS.ProcessEnv = { ZEPHYR_DESKTOP_MODE: "packaged", PATH: "/usr/bin" };
    inheritShellEnv(target, { PATH: "/opt/homebrew/bin" });
    expect(target).toEqual({ ZEPHYR_DESKTOP_MODE: "packaged", PATH: "/opt/homebrew/bin" });
  });

  test("只数真正变了的键（日志按它计数）", () => {
    const target: NodeJS.ProcessEnv = { PATH: "/usr/bin", KEEP: "same" };
    const changed = inheritShellEnv(target, { PATH: "/opt/homebrew/bin", KEEP: "same" });
    expect(changed).toEqual(["PATH"]);
  });

  test("登录 shell 取不到时不报错，也不清空进程环境（尽力而为，不该让壳起不来）", async () => {
    await expect(loginShellEnv("/nonexistent/shell")).resolves.toEqual({});
    const target: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
    expect(inheritShellEnv(target, {})).toEqual([]);
    expect(target).toEqual({ PATH: "/usr/bin" });
  });
});

describe("默认 shell", () => {
  test("进程里有 SHELL 就用它", () => {
    vi.stubEnv("SHELL", "/bin/bash");
    expect(defaultShellPath()).toBe("/bin/bash");
  });

  test("GUI 启动没有 SHELL 时回落到账号的登录 shell（否则整段 rc 都不读）", () => {
    vi.stubEnv("SHELL", "");
    const accountShell = userInfo().shell;
    expect(defaultShellPath()).toBe(
      accountShell === null || accountShell === "" ? undefined : accountShell,
    );
  });
});

// 宿主 env 守卫（issue #13）：第三方插件把 `ELECTRON_NO_ASAR` 写进宿主 `process.env` 且不还原，宿主派生的
// 子进程就全丢 asar 支持（症状落在 `pwsh` / `glob` / `grep` / 后台任务 / 终端上，报错却指向别处）。
// 这里判的是「真表干净」与「真子进程看不到」，不是守卫的内部结构。
describe("宿主 env 守卫", () => {
  test("装之前中的毒被擦掉；装之后写不进去；真子进程看不到（继承与显式 env 两条路）", async () => {
    await withGuardedEnv(async () => {
      // 壳在插件激活之前就装了守卫，但 CLI / 登录 shell 可能已经把毒递进来了：装的时候先擦一次。
      process.env.ELECTRON_NO_ASAR = "1";
      guardHostEnv();
      expect(Object.keys(process.env)).not.toContain("ELECTRON_NO_ASAR");

      // 插件激活期投毒：写成功（不炸它），但真表不落。
      process.env.ELECTRON_NO_ASAR = "1";
      expect(Object.keys(process.env)).not.toContain("ELECTRON_NO_ASAR");

      await expect(probe()).resolves.toEqual({ noAsar: null, runAsNode: null });
      await expect(probe(process.env)).resolves.toEqual({ noAsar: null, runAsNode: null });
    });
  });

  test("遍历面：in 为 false、读回 undefined（不是空串）、大写小写都挡（Windows 环境名不区分大小写）", async () => {
    await withGuardedEnv(async () => {
      guardHostEnv();
      process.env.ELECTRON_NO_ASAR = "1";
      process.env.electron_no_asar = "1";
      expect("ELECTRON_NO_ASAR" in process.env).toBe(false);
      expect("electron_no_asar" in process.env).toBe(false);
      expect(process.env.ELECTRON_NO_ASAR).toBeUndefined();
    });
  });

  test("反向①：要透传的 `ELECTRON_RUN_AS_NODE` 不被摘，真子进程看得到", async () => {
    await withGuardedEnv(async () => {
      process.env.DSH_PTC_ELECTRON_RUN_AS_NODE = "1";
      process.env.ELECTRON_RUN_AS_NODE = "1";
      guardHostEnv();
      expect(process.env.ELECTRON_RUN_AS_NODE).toBe("1");
      expect(process.env.DSH_PTC_ELECTRON_RUN_AS_NODE).toBe("1");
      await expect(probe()).resolves.toEqual({ noAsar: null, runAsNode: "1" });
    });
  });

  test("反向②：父进程没设时不许凭空造出这个键", async () => {
    await withGuardedEnv(async () => {
      delete process.env.ELECTRON_NO_ASAR;
      guardHostEnv();
      expect(process.env.ELECTRON_NO_ASAR).toBeUndefined();
      await expect(probe()).resolves.toEqual({ noAsar: null, runAsNode: null });
    });
  });

  test("幂等：连调两次行为不变，也不套一层 Proxy（探针键读回原值，毒照样写不进）", async () => {
    await withGuardedEnv(async () => {
      guardHostEnv();
      process.env.ZEPHYR_GUARD_PROBE = "kept";
      guardHostEnv();
      expect(process.env.ZEPHYR_GUARD_PROBE).toBe("kept");
      process.env.ELECTRON_NO_ASAR = "1";
      expect(process.env.ELECTRON_NO_ASAR).toBeUndefined();
      delete process.env.ZEPHYR_GUARD_PROBE;
    });
  });
});
