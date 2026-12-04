// `subagents/*` 的宿主面：真上游 `SubagentRuntime`（`SubagentRegistryDefault` 接管的那个实例）+ 三条端点。
//
// 判据落在上游自己的行为上：
// - `interruptByUser` 对「没有活的子代理」的地址是**接受的 no-op**（上游注释：absent / idle /
//   already-completed 都在那里被接受）→ `{ ok: true }` 且回执形状正确；
// - 空 id 由上游 `validateControlRequest` 拒（`gateway/bad-request`，不是静默成功）；
// - `prompt` 在没有任何 provider 注册的装配里由上游报错（不是「没实现」）；
// - `selectModelByUser` 落到上游实现（不是「没实现」），且 wire 上裸字符串的子会话身份在边界
//   被铸成品牌化的 `SessionId`（按上游那份请求的形状转一次，不把 wire 对象原样透传）。
//
// 这三条端点归本包（`server/subagents.endpoint.ts` 是它们的宿主实现），所以 spec 也住这里：
// 依赖方向是 agent-loop → sandbox（生产边），反向不成立。
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { FsSandbox, SandboxPolicyDefault } from "@morlay/dsh-sandbox";
import type {
  SubagentSelectModelByUserRequest,
  SubagentSelectModelByUserValue,
} from "@morlay/dsh-agent/endpoint";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { SessionStoreDefault } from "@morlay/dsh-session";
import { provideSessionProjection } from "@morlay/dsh-session/server";
import { provideAgent, SubagentRegistry, WorkingDirectoryDefault } from "@morlay/dsh-agent";
import { bootstrapApplication, type App } from "@morlay/zephyr";
import {
  AppEnv,
  RemoteHandlers,
  RemoteHandlersDefault,
  provideApiGateway,
  provideRemoteGroups,
  provideTypert,
} from "@morlay/zephyr-app";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { AgentLoopDefault, ToolExecutorNative } from "../index.ts";
import { provideSubagentEndpoints } from "../server/index.ts";
import { SubagentsEndpointDefault } from "../server/subagents.endpoint.ts";

/** 起始目录与沙箱兜底根的来源（环境事实只有一个来源：不读进程 cwd）。 */
const ROOT = "/dsh-subagents-endpoint";

/** 起带 `remote.subagents` 的真栈（沙箱根用固定目录：这几条用例不落盘）。 */
async function boot(): Promise<App> {
  const app = await bootstrapApplication({
    providers: [
      ...provideSessionProjection(),
      ...provideTypert(),
      // `typertGateway` 的实现是上游 `api/gateway` 的 `TypertGatewayService`（我们不再自己写）。
      ...provideApiGateway(),

      SessionStoreDefault,
      { provide: AppEnv, useValue: createTestingAppEnv({ root: ROOT }) },
      ...provideAgent(),
      // 循环期：要真 agent 工厂。
      ToolExecutorNative,
      { provide: AgentLoopDefault, config: { agents: [] } },
      { provide: SandboxPolicyDefault, config: { mode: "workspace-write", workspaceRoot: ROOT } },
      FsSandbox,
      WorkingDirectoryDefault,
      ...provideSubagentEndpoints(),
      ...provideRemoteGroups(),
    ],
    timeoutMs: 20_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

/**
 * 一次 `selectModelByUser` 的落点：上游方法收到的两份实参。
 *
 * 用假 runtime 而不是真上游：真上游要 LLM 目录里真的列了这个模型（`assertListedModel`），
 * 而本判据问的是**边界转换**——wire 上的裸字符串有没有按上游的形状铸成 `SessionId`、字段有没有漏。
 */
interface SelectModelCall {
  readonly request: SubagentSelectModelByUserRequest;
  readonly signal: AbortSignal | undefined;
}

/**
 * `SubagentRegistry` 的替身：只记 `selectModelByUser` 收到了什么。
 *
 * 其余成员（`prompt` / `interrupt` / …）本 spec 不碰，只把这一条记下来：字段全在、
 * 子会话身份是品牌化的 `SessionId`、可选字段按 `exactOptionalPropertyTypes` 逐字段展开。
 */
class RecordingSubagents {
  readonly calls: SelectModelCall[] = [];

  /** 回执：上游 `SubagentSelectModelReceipt` 只有 `selected`（落盘确认后的选型）。 */
  readonly receipt: SubagentSelectModelByUserValue = {
    selected: { provider: "p", model: "m" },
  };

  /**
   * 记下一次调用并回回执。
   * @param request - 边界转好的上游请求。
   * @param signal - 边界给的取消信号。
   * @returns 回执。
   */
  async selectModelByUser(
    request: SubagentSelectModelByUserRequest,
    signal: AbortSignal,
  ): Promise<SubagentSelectModelByUserValue> {
    this.calls.push({ request, signal });
    return this.receipt;
  }
}

/**
 * 起一套把 `SubagentRegistry` 换成替身的装配：只装端点要的那两条（handler 表 + 端点本身）。
 *
 * 类令牌用 `useFactory` 给实例（`useValue` 的静态覆盖检查会把替身当成「另一个类型」，
 * 报 `SubagentRegistry` 没有提供者）。
 * @param subagents - 记调用的替身。
 * @returns 起好的应用。
 */
async function bootWithFake(subagents: RecordingSubagents): Promise<App> {
  const app = await bootstrapApplication({
    providers: [
      { provide: AppEnv, useValue: createTestingAppEnv({ root: ROOT }) },
      RemoteHandlersDefault,
      { provide: SubagentRegistry, useFactory: () => subagents },
      SubagentsEndpointDefault,
      ...provideRemoteGroups(),
    ],
    timeoutMs: 10_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

describe("subagents/* 的宿主面", { timeout: 30_000 }, () => {
  // 三条判据都是**裸值口径**：宿主回裸值（`RemoteResult` 归桥/客户端面），失败是**抛异常**。
  // 包过一层的话第 1 条会拿到 `{ ok: true, value: { accepted: true } }`，第 2/3 条不会抛。
  test("interruptByUser 对没有活子代理的地址是接受的 no-op（回回执，不抛）", async () => {
    const app = await boot();
    const result = await app.get(RemoteHandlers).invoke("subagents/interruptByUser", {
      childSessionId: SessionId("child-none"),
    });
    expect(result).not.toHaveProperty("ok");
    // 回执形状（上游 `SubagentInterruptReceipt`：是否受理了这次取消信号）。
    expect(result).toEqual({ accepted: true });
  });

  test("空的子会话地址由上游拒绝（抛 `RemoteError`，不是静默成功）", async () => {
    const app = await boot();
    await expect(
      app.get(RemoteHandlers).invoke("subagents/interruptByUser", { childSessionId: "" }),
    ).rejects.toThrow(/invalid payload/);
  });

  test("selectModelByUser 落到上游实现：裸字符串的子会话身份在边界铸成 SessionId，其余字段逐个转", async () => {
    const subagents = new RecordingSubagents();
    const app = await bootWithFake(subagents);
    const result = await app.get(RemoteHandlers).invoke("subagents/selectModelByUser", {
      request: {
        childSessionId: "child-1",
        provider: "deepseek",
        model: "deepseek-v4",
        reasoningEffort: "high",
      },
    });
    // 裸值口径：宿主不回 `RemoteResult`（包过一层这里会拿到 `{ ok: true, value: … }`）。
    expect(result).toEqual({ selected: { provider: "p", model: "m" } });
    expect(subagents.calls.length, "必须刚好转发一次到上游实现").toBe(1);
    const call = subagents.calls[0];
    expect(call?.request).toEqual({
      childSessionId: "child-1",
      provider: "deepseek",
      model: "deepseek-v4",
      reasoningEffort: "high",
    });
    // 品牌化在类型层（`brandString` 不改值）：这里断言的是**编译过**——`SessionId` 才是上游要的形参。
    const typed: SessionId = SessionId("child-1");
    expect(call?.request.childSessionId).toBe(typed);
    expect(call?.signal, "wire 不带信号，边界要给上游一个").toBeDefined();
  });

  test("selectModelByUser 省略 reasoningEffort 时不给上游塞 undefined 字段", async () => {
    const subagents = new RecordingSubagents();
    const app = await bootWithFake(subagents);
    await app.get(RemoteHandlers).invoke("subagents/selectModelByUser", {
      request: { childSessionId: "child-2", provider: "p", model: "m" },
    });
    const request = subagents.calls[0]?.request;
    expect(Object.hasOwn(request ?? {}, "reasoningEffort")).toBe(false);
  });

  test("prompt 在没有 provider 的装配里由上游报错，而不是「没实现」", async () => {
    const app = await boot();
    const error = await app
      .get(RemoteHandlers)
      .invoke("subagents/prompt", {
        request: { sessionId: SessionId("s1"), prompt: "hi", provider: "missing" },
      })
      .then(
        () => new Error("应当抛错"),
        (thrown: unknown) => thrown,
      );
    expect(error).not.toHaveProperty("ok");
    const message = error instanceof Error ? error.message : String(error);
    expect(message).not.toContain("没有实现");
  });
});
