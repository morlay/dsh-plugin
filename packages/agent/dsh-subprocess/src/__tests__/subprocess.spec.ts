/**
 * subprocess 域的真装配：`provideSubprocess()` 装的是上游 `LocalSubprocessRuntime`（经 `fromCordis` 接管）。
 *
 * 用例走真实现：`resolveExecutable` 真读 PATH。这条能力从 `dsh-shell` 迁来——上游本来就是独立包，
 * 本仓因此也独立成域（契约 + 实现 + 装配都在这里）。
 */
import { access } from "node:fs/promises";
import { bootstrapApplication, type App } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { Subprocess, SubprocessDefault } from "../index.ts";
import { provideSubprocess } from "../server/index.ts";

/** 起本域的装配。 */
async function boot(): Promise<App> {
  const app = await bootstrapApplication({ providers: [...provideSubprocess()], timeoutMs: 20_000 });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

describe("subprocess 域的基础装配", () => {
  test("`provideSubprocess()` 装上游那一份实现", () => {
    expect(provideSubprocess()).toEqual([SubprocessDefault]);
  });

  test("`resolveExecutable` 真的解析到 PATH 上的可执行文件", { timeout: 20_000 }, async () => {
    const app = await boot();
    const resolved = await app.get(Subprocess).resolveExecutable("bash");
    expect(typeof resolved).toBe("string");
    expect(resolved).toContain("bash");
    // 异步判据（`node/no-sync`）：能 access 到才算真文件。
    await expect(access(resolved), `解析结果要是真文件：${resolved}`).resolves.toBeUndefined();
  });

  test("不存在的命令走失败面（不是返回空串）", { timeout: 20_000 }, async () => {
    const app = await boot();
    await expect(
      app.get(Subprocess).resolveExecutable("dsh-spec-no-such-command-xyz"),
    ).rejects.toThrow();
  });
});
