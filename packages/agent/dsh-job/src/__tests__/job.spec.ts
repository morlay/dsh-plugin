// job 域的局部闭环：真 `LocalJobRegistry`（上游）经 `JobRegistryDefault` 接管。
//
// 断言落在注册表自己的语义上：空装配下目录是空的、查不到的 id 直接失败（不静默给 undefined），
// 而不是「令牌能解析」这一条——契约面是空的，能解析本身不说明什么。
import { JobId } from "@deepseek-ai/dsh-jobs";
import { ToolRegistrations } from "@morlay/dsh-agent";
import {
  AgentScopedRows,
  AgentScopedRowsDefault,
  SystemPromptDefault,
  ToolRegistryDefault,
  ToolRegistrationsDefault,
} from "@morlay/dsh-agent";
import { JobRegistry } from "@morlay/dsh-job";
import { provideJob } from "@morlay/dsh-job/server";
import { provideSessionProjection } from "@morlay/dsh-session/server";
import { bootstrapApplication, type App, type Context } from "@morlay/zephyr";
import { provideTypert, provideApiGateway } from "@morlay/zephyr-app";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";

async function boot(): Promise<App> {
  const app = await bootstrapApplication({
    // `provideJob` 现在还带 `remote.job` 的宿主面（上游 `JobController` 要 `typert` 与 wire 的 handler 表）。
    providers: [
      ...provideTypert(),
      // `typertGateway` 的实现是上游 `api/gateway` 的 `TypertGatewayService`（我们不再自己写）。
      ...provideApiGateway(),
      // 上游 `system-prompt` 的 `[Service.init]` 里要 `sessionProjections.register(...)`（0.2.3 起）：
      // 投影注册表是它的显式依赖。
      ...provideSessionProjection(),
      SystemPromptDefault,
      ToolRegistryDefault,
      ToolRegistrationsDefault,
      // per-agent 行的装行能力：`ToolJobs` 声明了 `@AgentScoped()`。
      AgentScopedRowsDefault,
      ...provideJob(),
    ],
    timeoutMs: 10_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

describe("job 域", () => {
  test("令牌由上游注册表兑现，空装配下目录为空", async () => {
    const app = await boot();
    const jobs = app.get(JobRegistry);
    expect(jobs.list()).toEqual([]);
  });

  test("这个域的工具行按 agent 装：装进某个 scope 之后 `job_list` 才登记", async () => {
    const app = await boot();
    // `ToolJobs` 声明了 `@AgentScoped()`：装配期不装根，工具也就还没登记。
    expect(app.get(ToolRegistrations).getAll()).toEqual([]);

    const scope = (app.ctx as unknown as Context).extend();
    await app.get(AgentScopedRows).install(scope);
    expect(
      app
        .get(ToolRegistrations)
        .getAll()
        .map((tool) => tool.name),
    ).toContain("job_list");
  });

  test("查不到的 id 直接失败，不静默给空值", async () => {
    const app = await boot();
    expect(() => app.get(JobRegistry).get(JobId("no-such-job"))).toThrow(/unknown job/);
  });
});
