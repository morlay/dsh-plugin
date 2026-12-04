// 临时探针：teammate（Agent Teams）的端到端面——成员资格决定工具可见性、任务板全流程、
// 以及 spawn 一个队友之后按名字分配任务。用假 LLM，不联网。
import {
  AgentDirectory,
  Llm,
  SubagentRegistry,
  ToolRegistrations,
  ToolRegistry,
  provideAgent,
  provideWorkingDirectory,
} from "@morlay/dsh-agent";
import { LlmAdapter, ToolCallId } from "@morlay/dsh-agent/server";
import { FakeLlmAdapter } from "@morlay/dsh-agent/testing";
import { provideAgentLoop } from "@morlay/dsh-agent-loop";
import { AgentLoop } from "@morlay/dsh-agent-loop/contract";
import { SessionProjectionStore } from "@morlay/dsh-session";
import { SandboxPolicyDefault, provideSandbox } from "@morlay/dsh-sandbox";
import {
  provideSession,
  provideSessionProjection,
  provideSessionQuerySqlite,
} from "@morlay/dsh-session/server";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { provideSessionPersistence } from "@morlay/dsh-session-persistence";
import { provideSubprocess } from "@morlay/dsh-subprocess/server";
import { provideShell } from "@morlay/dsh-shell/server";
import { agentPresetProjection } from "@morlay/session-mode";

/** 一份投影单元（本包的投影键是自有的，形状取 `agentPresetProjection` 的返回）。 */
type ProjectionUnit = ReturnType<typeof agentPresetProjection>;
import { bootstrapApplication, configure, type App } from "@morlay/zephyr";
import { AppEnv, RemoteHandlersDefault } from "@morlay/zephyr-app";
import { describe, expect, test, type TestingAppEnv } from "@morlay/zephyr-app/testing";
import { TeamServiceDefault, provideAgentTeam } from "../server/index.ts";
import type { Agent } from "@morlay/dsh-agent/contract";

/**
 * 工具回的是一段 JSON 文本（外部形状）：解析后逐字段读，不在调用点断言。
 * @param text - 工具结果里的文本。
 * @returns 解析结果（`unknown`）。
 */
function jsonOf(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

/**
 * 读一个字符串字段。
 * @param value - 待读的值。
 * @param key - 字段名。
 * @returns 字段值；没有或不是字符串时 `undefined`。
 */
function stringFieldOf(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
  const field: unknown = Reflect.get(value, key);
  return typeof field === "string" ? field : undefined;
}

/**
 * 读一个数字字段。
 * @param value - 待读的值。
 * @param key - 字段名。
 * @returns 字段值；没有或不是数字时 `undefined`。
 */
function numberFieldOf(value: unknown, key: string): number | undefined {
  if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
  const field: unknown = Reflect.get(value, key);
  return typeof field === "number" ? field : undefined;
}

/** 团队服务上本 spec 要调的那一面（`TeamServiceDefault` 的实例类型是适配行的 `unknown`）。 */
interface TeamToggle {
  setEnabled(agent: Agent, enabled: boolean): Promise<void>;
}

/**
 * 判一个值是不是团队服务的开关面。
 * @param value - `app.get(TeamServiceDefault)` 的读数。
 * @returns `setEnabled` 可调用时为 `true`。
 */
function isTeamToggle(value: unknown): value is TeamToggle {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "setEnabled") === "function";
}

/** 投影注册表在本 spec 里只用到 `register` 这一面（与 `@morlay/session-mode` 的 port 同一判据）。 */
interface ProjectionUnits {
  register(definition: ProjectionUnit): Promise<unknown>;
}

/**
 * 取投影注册表的登记面（`SessionProjectionStore.register` 的入参类型要求上游投影表的键，
 * 本包的投影键是自有的，走 `@morlay/session-mode` 那条窄面登记的同一件事）。
 * @param registrations - `sessionProjections` 服务。
 * @returns 只认 `register` 的面。
 * @throws 注册表没有 `register`（装配面变了）。
 */
function projectionUnitsOf(registrations: object): ProjectionUnits {
  const register: unknown = Reflect.get(registrations, "register");
  if (typeof register !== "function") throw new Error("sessionProjections 没有 register：装配面换了实现？");
  return {
    register: async (definition) => register.call(registrations, definition),
  };
}

/** 运行环境替身：数据根就是本文件的临时目录。 */
let callNumber = 0;
const signal = new AbortController().signal;

/**
 * 起一套带团队两行的真栈（假 LLM）。
 * @returns 应用、团队服务与循环服务。
 */
async function boot(appEnv: TestingAppEnv, adapter: LlmAdapter = new FakeLlmAdapter("队友收到。")) {
  const app = await bootstrapApplication({
    providers: [
      { provide: AppEnv, useValue: appEnv },
      ...provideSessionPersistence(),
      ...provideSession(),
      ...provideSessionProjection(),
      ...provideSessionQuerySqlite(),
      ...provideAgent(),
      ...provideSubprocess(),
      ...provideShell(),
      ...provideSandbox(
        configure(SandboxPolicyDefault, {
          mode: "workspace-write",
          workspaceRoot: appEnv.values.dataDir,
        }),
      ),
      ...provideWorkingDirectory(),
      RemoteHandlersDefault,
      ...provideAgentLoop(),
      ...provideAgentTeam(),
    ],
    timeoutMs: 60_000,
  });
  app.get(Llm).registerAdapter(["mock"], adapter);
  // 只注册会话模式里的 agentPreset 投影（子代理续跑读的那份会话事实）：
  // 装整套会话模式会按模式名单收窄工具，那是另一件事，会盖住本 spec 要判的团队工具可见性。
  // 只注册这一条投影：它的定义按 `@morlay/session-mode` 的窄面写（键是自有的），登记走同一个面。
  await projectionUnitsOf(app.get(SessionProjectionStore)).register(agentPresetProjection("ptc"));
  const teams = app.get(TeamServiceDefault);
  if (!isTeamToggle(teams)) throw new Error("团队服务没有 setEnabled：适配行或上游变了");
  return { app, teams };
}

/**
 * 这一轮 agent 能看到哪些工具。
 *
 * 上游 alpha.3 删掉了 `resolve()`（连同 `toolSet`）：模型面就是**根注册表**的条目，
 * 而本 spec 装的是 native 根，它的条目等于该作用域可见的注册项。
 */
async function toolNames(app: App, agent: Agent) {
  return app
    .get(ToolRegistrations)
    .getAll(agent)
    .map((tool) => tool.name)
    .sort();
}

/** 执行一个工具并取出文本结果。 */
async function run(app: App, agent: Agent, name: string, args: unknown) {
  const tools = app.get(ToolRegistry);
  {
    // `execute` 的入参、批次结果都是上游的类型（`ToolBatchInput` / `ToolBatchResult`）：直接构造即可。
    const batch = await tools.execute({
      calls: [
        {
          type: "tool-call",
          id: ToolCallId(`team-call-${String(++callNumber)}`),
          name,
          arguments: JSON.stringify(args),
        },
      ],
      signal,
      agent,
    });
    const first = batch.results[0];
    const text =
      first === undefined
        ? ""
        : first.result.content
            .flatMap((block) =>
              block.type === "text" && block.text !== undefined ? [block.text] : [],
            )
            .join("");
    return { text, isError: first?.result.isError === true };
  }
}

describe("teammate（Agent Teams）端到端", () => {
  test(
    "setEnabled 之后 agentTeam 投影跟着翻（浏览器开关读的就是这一份）",
    { timeout: 60_000 },
    async ({ appEnv }) => {
      const { app, teams } = await boot(appEnv);
      try {
        const loop = app.get(AgentLoop);
        const lead = await loop.create(SessionId("team-projection"), {
          provider: "mock",
          model: "mock",
        });
        // 投影挂在 `snapshot(session).values` 里（与 `session-stats.spec` 同一口径）；浏览器
        // `useProjection('agentTeam')` 读的就是这一份 view。
        const store = app.get(SessionProjectionStore);
        const enabledOf = (): boolean => {
          const values = store.snapshot(lead.session).values;
          return values["agentTeam"]?.enabled === true;
        };
        const setEnabled = (enabled: boolean): Promise<void> => teams.setEnabled(lead, enabled);

        expect(enabledOf(), "默认关").toBe(false);
        await setEnabled(true);
        expect(enabledOf(), "启用后投影跟着翻").toBe(true);
        await setEnabled(false);
        expect(enabledOf(), "关闭后投影跟着翻").toBe(false);
      } finally {
        await app.dispose();
      }
    },
  );

  test(
    "成员资格决定团队工具是否可见；任务板走完 create→list→claim→complete",
    { timeout: 120_000 },
    async ({ appEnv }) => {
      const { app, teams } = await boot(appEnv);
      try {
        const loop = app.get(AgentLoop);
        const lead = await loop.create(SessionId("team-e2e-lead"), {
          provider: "mock",
          model: "mock",
        });

        const before = await toolNames(app, lead);
        console.log(
          "未启用团队的工具有 team_task_*：",
          before.filter((name) => name.startsWith("team_task_")),
        );

        await teams.setEnabled(lead, true);
        const after = await toolNames(app, lead);
        console.log(
          "启用团队后的 team_task_*：",
          after.filter((name) => name.startsWith("team_task_")),
        );
        expect(after.filter((name) => name.startsWith("team_task_"))).toEqual([
          "team_task_create",
          "team_task_get",
          "team_task_list",
          "team_task_update",
        ]);

        const created = await run(app, lead, "team_task_create", {
          subject: "端到端任务",
          description: "验证任务板",
        });
        console.log("create →", created.text);
        expect(created.isError).toBeFalsy();
        const createdTask = jsonOf(created.text);
        const taskId = stringFieldOf(createdTask, "id") ?? "";
        const taskRevision = numberFieldOf(createdTask, "revision") ?? 0;
        expect(taskId).toBeTruthy();

        const listed = await run(app, lead, "team_task_list", {});
        console.log("list →", listed.text);
        expect(JSON.parse(listed.text)).toMatchObject({ tasks: [{ id: taskId }] });

        const claimed = await run(app, lead, "team_task_update", {
          task_id: taskId,
          expected_revision: taskRevision,
          action: "claim",
        });
        console.log("claim →", claimed.text);
        expect(JSON.parse(claimed.text)).toMatchObject({ status: "in_progress" });

        const claimedRevision = numberFieldOf(jsonOf(claimed.text), "revision") ?? 0;
        const completed = await run(app, lead, "team_task_update", {
          task_id: taskId,
          expected_revision: claimedRevision,
          action: "complete",
        });
        console.log("complete →", completed.text);
        expect(JSON.parse(completed.text)).toMatchObject({ status: "completed" });

        // 派一个队友：假 LLM 回一句后转 idle；任务板要能按它的名字分配。
        const subagents = app.get(SubagentRegistry);
        // `SubagentRegistry.startActivation` 是上游签名（`SubagentRuntime["startActivation"]`）：直接调。
        const teammate = await subagents.startActivation({
          provider: "spawn",
          label: "worker",
          prompt: [{ type: "text", text: "待命" }],
          parent: lead,
          signal,
          delivery: "parent",
        });
        console.log("队友 →", teammate.name, String(teammate.childId));

        const agents = await run(app, lead, "list_agents", {});
        console.log("list_agents →", agents.text);
        expect(agents.text).toContain(teammate.name);

        const shared = await run(app, lead, "team_task_create", {
          subject: "交给队友的活",
          description: "按名字分配",
        });
        const sharedJson = jsonOf(shared.text);
        const sharedId = stringFieldOf(sharedJson, "id") ?? "";
        const sharedRevision = numberFieldOf(sharedJson, "revision") ?? 0;
        const assigned = await run(app, lead, "team_task_update", {
          task_id: sharedId,
          expected_revision: sharedRevision,
          action: "reassign",
          owner: teammate.name,
        });
        console.log("reassign →", assigned.text);
        expect(JSON.parse(assigned.text)).toMatchObject({ owner: teammate.name });

        const filtered = await run(app, lead, "team_task_list", { owner: teammate.name });
        console.log("按名字过滤 →", filtered.text);
        expect(JSON.parse(filtered.text)).toMatchObject({
          tasks: [{ id: sharedId, owner: teammate.name }],
        });

        const sent = await run(app, lead, "send_message", {
          agent: teammate.name,
          message: "继续待命",
        });
        console.log("send_message →", sent.text);
        expect(sent.isError).toBeFalsy();

        // 不在这里调 `wait_agent`：上游只收 timeout_ms 10000..3600000，跑一次就是固定 10s 墙钟；
        // 而这条用例对它没有任何判据（「消息送达」「任务分派」上面已经断完了），等出来的结果只进了 log。
        await teammate.dispose();
      } finally {
        await app.dispose().catch(() => {});
      }
    },
  );

  test(
    "idle 的队友能被消息唤醒（续跑不需要 preset roster）",
    { timeout: 120_000 },
    async ({ appEnv }) => {
      const { app, teams } = await boot(appEnv);
      try {
        const lead = await app
          .get(AgentLoop)
          .create(SessionId("team-e2e-resume"), { provider: "mock", model: "mock" });
        await teams.setEnabled(lead, true);

        // `SubagentRegistry` 契约面自带 `startActivation` / `sendMessage`（上游签名）：直接调。
        const subagents = app.get(SubagentRegistry);
        const child = await subagents.startActivation({
          provider: "spawn",
          label: "worker",
          prompt: [{ type: "text", text: "第一轮" }],
          parent: lead,
          signal,
          delivery: "parent",
        });
        // 假 LLM 一轮就结束：等它转 idle 再发消息——投影兜底时这一步会抛
        // "selecting a child agent preset requires the agent-presets service"。
        // 等**条件**而不是等 2s：`whenIdle` 说的就是「这一轮连同它释放的唤醒工作都跑完了」。
        const spawned = app.get(AgentDirectory).get(child.childId);
        if (spawned === undefined) throw new Error("队友没进 AgentDirectory：无从等它转 idle");
        await spawned.whenIdle();
        const messageId = await subagents.sendMessage(
          lead,
          child.childId,
          [{ type: "text", text: "第二轮" }],
          { signal },
        );
        console.log("续跑送达 →", String(messageId));
        expect(typeof messageId).toBe("string");
        await child.dispose();
      } finally {
        await app.dispose().catch(() => {});
      }
    },
  );

  test("任务板的依赖与 revision CAS", { timeout: 120_000 }, async ({ appEnv }) => {
    const { app, teams } = await boot(appEnv);
    try {
      const lead = await app
        .get(AgentLoop)
        .create(SessionId("team-e2e-board"), { provider: "mock", model: "mock" });
      await teams.setEnabled(lead, true);

      const first = await run(app, lead, "team_task_create", {
        subject: "先做",
        description: "被依赖的那条",
      });
      const firstJson = jsonOf(first.text);
      const firstId = stringFieldOf(firstJson, "id") ?? "";
      const firstRevision = numberFieldOf(firstJson, "revision") ?? 0;
      const second = await run(app, lead, "team_task_create", {
        subject: "后做",
        description: "依赖前一条",
        blocked_by: [firstId],
      });
      console.log("带依赖的任务 →", second.text);
      expect(JSON.parse(second.text)).toMatchObject({ ready: false });

      const claimed = await run(app, lead, "team_task_update", {
        task_id: firstId,
        expected_revision: firstRevision,
        action: "claim",
      });
      const completed = await run(app, lead, "team_task_update", {
        task_id: firstId,
        expected_revision: numberFieldOf(jsonOf(claimed.text), "revision") ?? 0,
        action: "complete",
      });
      expect(JSON.parse(completed.text)).toMatchObject({ status: "completed" });

      const blockedId = stringFieldOf(jsonOf(second.text), "id") ?? "";
      const ready = await run(app, lead, "team_task_get", { task_id: blockedId });
      console.log("依赖完成后 →", ready.text);
      expect(JSON.parse(ready.text)).toMatchObject({ ready: true });

      // 旧 revision 再改动：CAS 必须拒绝，而不是静默覆盖。
      const stale = await run(app, lead, "team_task_update", {
        task_id: firstId,
        expected_revision: firstRevision,
        action: "reopen",
      });
      console.log("旧 revision →", stale.text);
      expect(stale.isError).toBe(true);
    } finally {
      await app.dispose().catch(() => {});
    }
  });

  test("运行中的队友能被 interrupt_agent 打断", { timeout: 120_000 }, async ({ appEnv }) => {
    const { app, teams } = await boot(appEnv, new HangLlmAdapter());
    try {
      const lead = await app
        .get(AgentLoop)
        .create(SessionId("team-e2e-interrupt"), { provider: "mock", model: "mock" });
      await teams.setEnabled(lead, true);

      const subagents = app.get(SubagentRegistry);
      const child = await subagents.startActivation({
        provider: "spawn",
        label: "hang",
        prompt: [{ type: "text", text: "一直跑" }],
        parent: lead,
        signal,
        delivery: "parent",
      });

      const interrupted = await run(app, lead, "interrupt_agent", { agent: child.name });
      console.log("interrupt →", interrupted.text, interrupted.isError);
      expect(interrupted.isError).toBeFalsy();

      await child.dispose();
    } finally {
      await app.dispose().catch(() => {});
    }
  });
});

/** 永远不回话的假模型：留给「打断运行中的队友」那条用例。 */
class HangLlmAdapter extends LlmAdapter {
  stream(): AsyncIterable<never> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise<IteratorResult<never>>(() => undefined),
      }),
    };
  }
}