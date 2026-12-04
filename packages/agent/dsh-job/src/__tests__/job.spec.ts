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

/**
 * 把一个子 ctx 交成本仓的 `Context` 面。
 *
 * `app.ctx.extend()` 交回的是上游 cordis 的 `Context`，而 `AgentScopedRows.install` 要的是
 * `@morlay/zephyr` 的 `Context`（同一个运行期对象，两份类型面：cordis 的方法混入与 `logger` / `reflect`
 * 只在后者上声明得全）。这里按**用得着的成员**校验一次，调用点不断言。
 * @param value - `extend()` 交回来的子 ctx。
 * @returns 同一个 ctx 的完整面。
 * @throws Error 缺成员时抛。
 */
function zephyrContextOf(value: unknown): Context {
  if (isZephyrContext(value)) return value;
  throw new Error("job spec：子 ctx 缺 cordis 的方法面（extend / on / effect / get / provide / plugin）");
}

function isZephyrContext(value: unknown): value is Context {
  if (typeof value !== "object" || value === null) return false;
  return ["extend", "on", "effect", "get", "provide", "plugin"].every(
    (name) => typeof Reflect.get(value, name) === "function",
  );
}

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

    const scope = zephyrContextOf(app.ctx.extend());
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
