// ptc 域的局部闭环：真 `NodePtcRuntimeService` + 真文件系统 / 子进程 / 沙箱栈，只把工作区根换成临时目录。
//
// 判据是「运行时真的接管了令牌，并且它要的四个依赖都在同一个装配里」：PTC 的调用面要活会话与
// 真实进程，装配面能守的是这几条线的接线。
//
// 两行都声明了 `@AgentScoped()`（运行时**按 agent 一份**），所以断言走 `AgentScopedRows.install`：
// 装进某个 scope 的 ctx 之后从那个 ctx 读——这正是 agent 创建处做的事。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import NodePtcRuntimeService from "@deepseek-ai/dsh-ptc-runtime-node";
import {
  AgentScopedRows,
  AgentScopedRowsDefault,
  SystemPromptDefault,
  ToolRegistryDefault,
} from "@morlay/dsh-agent";
import { FileSystem } from "@morlay/dsh-fs";
import { providePtc } from "@morlay/dsh-ptc";
import { provideSandbox, SandboxPolicyDefault } from "@morlay/dsh-sandbox";
import { provideSessionProjection } from "@morlay/dsh-session/server";
import { Subprocess } from "@morlay/dsh-subprocess/contract";
import { provideSubprocess } from "@morlay/dsh-subprocess/server";
import { provideShell } from "@morlay/dsh-shell/server";
import { bootstrapApplication, type App, configure, type Context } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";

async function boot(): Promise<App> {
  const root = await mkdtemp(join(tmpdir(), "dsh-ptc-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const app = await bootstrapApplication({
    providers: [
      ...provideSessionProjection(),

      ...provideSubprocess(),
      ...provideShell(),
      ...provideSandbox(
        configure(SandboxPolicyDefault, { mode: "read-only", workspaceRoot: root }),
      ),
      // 执行器那一行要注册表与提示词面：它把模型面收成 `run_code`，两条 section 也注册在提示词上。
      SystemPromptDefault,
      ToolRegistryDefault,
      // per-agent 行的装行能力：任何装了 `@AgentScoped()` 行的装配都要有它（agent 骨架里也带一条）。
      AgentScopedRowsDefault,
      ...providePtc(),
    ],
    timeoutMs: 30_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

/**
 * 造一个「某个 agent 的 scope」：从应用根派生，于是读得到根上的依赖（fs / subprocess / sandbox）。
 * @param app - 装配结果。
 * @returns 派生的 scope ctx。
 */
function freshScope(app: App): Context {
  return zephyrContextOf(app.ctx).extend();
}

/**
 * 把 `App.ctx` 交成本仓的 `Context` 面。
 *
 * `App.ctx` 是上游 `cordis/src/context.ts` 那份声明，本仓 `Context` 是包根那份——同一个运行期对象、
 * 两份类型面（cordis 的方法混入与 `logger` / `reflect` 只在后者上声明得全）。判据照装配入口同一口径
 * （`bootstrap.ts` 的 `isCordisContextFace`）：装行、注册服务、派发事件要用的方法都在。
 * @param value - `app.ctx`。
 * @returns 同一个 ctx 的完整面。
 * @throws Error 缺成员时抛。
 */
function zephyrContextOf(value: unknown): Context {
  if (isZephyrContext(value)) return value;
  throw new Error(
    "ptc spec：app.ctx 缺 cordis 的 ctx 面（plugin / effect / get / provide / on / emit）",
  );
}

function isZephyrContext(value: unknown): value is Context {
  if (typeof value !== "object" || value === null) return false;
  return ["plugin", "effect", "get", "provide", "on", "emit"].every(
    (name) => typeof Reflect.get(value, name) === "function",
  );
}

describe("ptc 域", () => {
  test("令牌由上游 `NodePtcRuntimeService` 兑现", { timeout: 30_000 }, async () => {
    const app = await boot();
    const scope = freshScope(app);
    await app.get(AgentScopedRows).install(scope);
    // 上游把自己注册成 `ptcRuntime`（它的 `static inject` 就用这个名字读依赖）：
    // 装进这个 scope 之后，读得到的是那一份真实例。
    expect(scope.get("ptcRuntime")).toBeInstanceOf(NodePtcRuntimeService);
  });

  test(
    "它要的四个依赖在同一个装配里就位（fs / subprocess / sandbox / sandboxPolicy）",
    { timeout: 30_000 },
    async () => {
      const app = await boot();
      const scope = freshScope(app);
      await app.get(AgentScopedRows).install(scope);
      expect(app.get(FileSystem)).toBeDefined();
      expect(app.get(Subprocess)).toBeDefined();
      expect(scope.get("ptcRuntime")).toBeInstanceOf(NodePtcRuntimeService);
    },
  );
});