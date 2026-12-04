// env-tool 域的局部闭环：真 `tool-bash` / `tool-fs` / `tool-fs-search` / `tool-working-directory`
// 四行 + 真的 shell / 沙箱 / 工作目录栈，只把工作区根换成临时目录。
//
// 两组判据：
// 1. 工具**真的登记进了工具注册表**：工具定义在上游，本仓的行只负责交依赖；
// 2. 沙箱升级的**批准通道**：受约束执行器在时 `bash` 广告 `sandbox_permissions`，且升级请求
//    先于执行被判定——没有批准服务时按 `SANDBOX_ESCALATION_UNAVAILABLE` 拒绝，命令一条都没跑。
import { ToolCallId } from "@deepseek-ai/dsh-llm";
import { executeToolFixture } from "@deepseek-ai/dsh-tool-testkit";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolRegistrations, ToolRegistry } from "@morlay/dsh-agent";
// 上游 native 根注册表（class 从 `./src/*` 出口取：包根只转类型）。测试直接装它，不牵 `dsh-agent-loop` 那条依赖边。
import { NativeToolRegistry } from "@deepseek-ai/dsh-tools/src/native-registry.ts";
import { projectToolSchema } from "@morlay/dsh-agent";
import { AgentDirectoryDefault, ToolRegistrationsDefault } from "@morlay/dsh-agent";
import { provideFsTools } from "../fs-tools.provide.ts";
import { provideSandbox, SandboxPolicyDefault } from "@morlay/dsh-sandbox";
import { provideSession, provideSessionProjection } from "@morlay/dsh-session/server";
import { provideSubprocess } from "@morlay/dsh-subprocess/server";
import { provideShell } from "@morlay/dsh-shell/server";

import { LlmDefault, SystemPromptDefault, ToolRegistryDefault } from "@morlay/dsh-agent";
import {
  AgentScopedRows,
  AgentScopedRowsDefault,
  WorkingDirectoryDefault,
  provideWorkingDirectory,
} from "@morlay/dsh-agent";
import { bootstrapApplication, type App, type Context, configure } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";

/** 一次调用的取消面（升级判定在读参数时就发生，signal 不会被真正用到）。 */
const signal = new AbortController().signal;

async function boot(): Promise<{ app: App; root: string }> {
  const root = await mkdtemp(join(tmpdir(), "dsh-env-tool-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const app = await bootstrapApplication({
    providers: [
      ...provideSession(),
      ...provideSessionProjection(),

      LlmDefault,
      SystemPromptDefault,
      ToolRegistryDefault,
      ToolRegistrationsDefault,
      AgentDirectoryDefault,
      ...provideSubprocess(),
      ...provideShell(),
      ...provideSandbox(
        configure(SandboxPolicyDefault, { mode: "workspace-write", workspaceRoot: root }),
      ),
      ...provideWorkingDirectory(configure(WorkingDirectoryDefault, { defaultDirectory: root })),
      // per-agent 行的装行能力：这四条工具行都声明了 `@AgentScoped()`（工具按 agent 注册）。
      AgentScopedRowsDefault,
      // 工具行按能力域分装：`bash` / 文件 / 检索都在 sandbox。
      ...provideFsTools(),
    ],
    timeoutMs: 30_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  // 上游 alpha.3 起 `ctx.tools.execute()` 只跑**选中的根注册表**的条目：没有根就是
  // `TOOL_REGISTRY_UNAVAILABLE`。这条用例走真执行路径，所以根得装上（native 根把各作用域的注册项
  // 当作模型面的条目，与生产装配里的 `ToolExecutorNative` 是同一份上游类）。
  app.get(ToolRegistry).setRoot(new NativeToolRegistry());
  return { app, root };
}

/** 把 per-agent 的行装进一个 agent scope，返回那个 scope（工具在这一层才登记）。 */
async function installAgentRows(app: App): Promise<Context> {
  const scope = zephyrContextOf(app.ctx).extend();
  await app.get(AgentScopedRows).install(scope);
  return scope;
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
    "sandbox spec：app.ctx 缺 cordis 的 ctx 面（plugin / effect / get / provide / on / emit）",
  );
}

function isZephyrContext(value: unknown): value is Context {
  if (typeof value !== "object" || value === null) return false;
  return ["plugin", "effect", "get", "provide", "on", "emit"].every(
    (name) => typeof Reflect.get(value, name) === "function",
  );
}

describe("env-tool 域", () => {
  test(
    "四条工具行都真的登记了工具（装进某个 agent 的 scope 之后）",
    { timeout: 30_000 },
    async () => {
      const { app } = await boot();
      // 这四条行都声明了 `@AgentScoped()`：装配期不装根，工具也就还没登记。
      expect(app.get(ToolRegistrations).getAll()).toEqual([]);

      await installAgentRows(app);

      const names = app
        .get(ToolRegistrations)
        .getAll()
        .map((tool) => tool.name);
      expect(names).toContain("bash");
      expect(names).toContain("read");
      expect(names).toContain("glob");
    },
  );

  test(
    "受约束执行器在时 `bash` 广告 `sandbox_permissions`（策略行与执行器都到位）",
    { timeout: 30_000 },
    async () => {
      const { app } = await boot();
      await installAgentRows(app);

      const definition = app
        .get(ToolRegistrations)
        .getAll()
        .find((item) => item.name === "bash");
      const schema = definition === undefined ? undefined : projectToolSchema(definition, false);
      if (schema === undefined) throw new Error("bash 没有 schema：工具行没装上");

      // 投影后的参数面（模型看到的那份）：enum 是封闭的升级目标词表，按组合的默认模式一次性钉死。
      const parameters = JSON.stringify(schema.parameters);
      expect(parameters).toContain("sandbox_permissions");
      expect(parameters).toContain("workspace-write");
      expect(parameters).toContain("danger-full-access");
    },
  );

  test(
    "升级请求先于执行判定：没有批准服务时以 `SANDBOX_ESCALATION_UNAVAILABLE` 拒绝，命令没跑",
    { timeout: 30_000 },
    async () => {
      const { app, root } = await boot();
      const scope = await installAgentRows(app);
      const marker = join(root, "escalation-marker");

      const result = await executeToolFixture(scope, {
        signal,
        callId: ToolCallId("call-escalation"),
        name: "bash",
        arguments: {
          command: "touch " + JSON.stringify(marker),
          description: "写一个标记文件",
          sandbox_permissions: "danger-full-access",
          justification: "验证升级请求先经过批准通道",
        },
      });

      expect(result.isError).toBe(true);
      if (!result.isError) throw new Error("升级请求不该被放行");
      expect(result.error.info?.code).toBe("SANDBOX_ESCALATION_UNAVAILABLE");
      expect(result.error.message).toContain("no approval service");
      // 判定在任何执行之前：命令的副作用不存在。
      await expect(access(marker)).rejects.toThrow();
    },
  );
});