// `provideTimeline()` 这一行的装配判据：**六个注入面都在、上游的产出真注册上了、卸载干净**。
//
// 为什么这个包要自带用例（而不是只靠装配层的整装用例）：timeline 读的是**服务面**（`ctx.get("settings")`），
// 服务面缺成员的后果是运行期 `describe is not a function`、整个 turn 失败 —— 那条事故的成因与「整份清单装得起来」
// 无关（装配当时是绿的）。一棵最小树就能把这条路径钉在离故障最近的地方。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { bootstrapApplication, type App, type ProviderList } from "@morlay/zephyr";
import { AppEnv, RemoteHandlersDefault, SettingSchema } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import {
  AgentDirectory,
  Llm,
  SystemPrompt,
  ToolRegistrations,
  ToolRegistry,
  provideAgent,
} from "@morlay/dsh-agent";
import { SessionProjectionStore, SessionStore } from "@morlay/dsh-session";
import { provideSession, provideSessionProjection } from "@morlay/dsh-session/server";
import { provideSessionPersistence } from "@morlay/dsh-session-persistence";
import { provideSetting } from "@morlay/dsh-setting/server";
import { provideTimeline } from "../index.ts";

/** 上游 timeline 宿主半注册的五个工具（`vendor/.../timeline/src/tools.ts` 的名字）。 */
const TIMELINE_TOOLS = [
  "timeline_tree",
  "timeline_tasks",
  "timeline_pull",
  "timeline_read",
  "timeline_reply",
] as const;

/**
 * 一棵装得下 timeline 的最小树：会话（持久化 + 存储 + 投影）→ agent 骨架 → 设置面 → timeline 自己。
 *
 * 顺序即依赖：上游 `inject` 的六个名字由它自己排边，这里只保证提供者都在同一棵树里。
 * @param root - 本次用例的临时根（数据根落在它下面）。
 * @returns provider 清单。
 */
function providersOf(root: string): ProviderList {
  return [
    { provide: AppEnv, useValue: createTestingAppEnv({ root }) },
    ...provideSessionPersistence(),
    ...provideSession(),
    ...provideSessionProjection(),
    ...provideAgent(),
    // `provideSetting()` 里带 wire 端点（`settings/describe` …），它要 `RemoteHandlers`。
    RemoteHandlersDefault,
    ...provideSetting(),
    ...provideTimeline(),
  ];
}

/**
 * 起一棵最小树，并把它登记到用例的收尾链上（失败也要卸载与删目录）。
 * @returns 装配好的应用与临时根。
 */
async function boot(): Promise<{ readonly app: App; readonly root: string }> {
  const root = await mkdtemp(join(tmpdir(), "dsh-timeline-"));
  const app = await bootstrapApplication({ providers: providersOf(root), timeoutMs: 120_000 });
  onTestFinished(async () => {
    await app.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return { app, root };
}

/**
 * 这一个作用域里注册的工具名（读注册项，不选根注册表：本装配可能是 PTC 根）。
 * @param app - 装配好的应用。
 * @returns 工具名。
 */
function toolNamesOf(app: App): readonly string[] {
  return app
    .get(ToolRegistrations)
    .getAll()
    .map((tool) => tool.name);
}

/** 设置服务面里本 spec 要的那一处（上游 timeline 只按名字读 `describe`）。 */
interface SettingsFace {
  describe(options?: { redactSecrets?: boolean }): readonly { ns: string; value: unknown }[];
}

/**
 * 按名字读到的 `settings` 是不是本 spec 要的那一面。
 *
 * 服务是**按名字**取的（`ctx.get("settings")`，与上游 timeline 同一条路），类型面在运行期才知道：
 * 判据落在本 spec 会调的那一个方法上（`describe` 是函数）——缺了它上游的 `uiLanguage` 会在运行期崩。
 * @param value - `ctx.get("settings", false)` 的读数。
 * @returns 是这一面为 `true`。
 */
function isSettingsFace(value: unknown): value is SettingsFace {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "describe") === "function"
  );
}

describe("timeline 的宿主半", () => {
  test("装得起来：六个注入面都在，上游的五个工具注册上了", { timeout: 120_000 }, async () => {
    const { app } = await boot();
    // 六个注入面就是 `timeline.service.ts` 里 `inject` 的那六个：缺一个上游 `mount` 会在装配期点名。
    expect(app.get(AgentDirectory)).toBeDefined();
    expect(app.get(SessionStore)).toBeDefined();
    expect(app.get(SessionProjectionStore)).toBeDefined();
    expect(app.get(ToolRegistry)).toBeDefined();
    expect(app.get(Llm)).toBeDefined();
    expect(app.get(SystemPrompt)).toBeDefined();
    // 产出全在注册项上（这一行不发布服务）：五个工具缺一个就是模型少一件能力。
    expect(toolNamesOf(app)).toEqual(expect.arrayContaining([...TIMELINE_TOOLS]));
  });

  // 事故回归钉：上游 timeline 的 `uiLanguage` getter 每轮运行读一次 `ctx.get("settings")?.describe(...)`。
  // 服务面缺 `describe` 时的现象是 `describe is not a function` + 整个 turn 失败，与「装得起来」无关。
  test(
    "上游按名字读设置面那条路走得通：`ctx.get('settings')?.describe(...)` 不崩、读得到 locale",
    { timeout: 120_000 },
    async () => {
      const { app } = await boot();
      // 一个最小可用的 `locale` schema：上游读的是 `value.preference`。
      app.get(SettingSchema).register("locale", {
        toJSON: () => ({
          uid: 1,
          refs: {
            1: { type: "object", dict: { preference: 2 } },
            2: { type: "string", meta: { default: "zh-CN" } },
          },
        }),
      });
      // 按**名字**读，不按令牌：上游 timeline 正是 `ctx.get("settings")`。
      const settings: unknown = app.ctx.get("settings", false);
      expect(
        isSettingsFace(settings),
        "服务面缺 `describe`：上游 timeline 的 uiLanguage 会在运行期崩",
      ).toBe(true);
      if (!isSettingsFace(settings)) return;
      const described = settings.describe({ redactSecrets: true });
      expect(Array.isArray(described)).toBe(true);
      expect(described.find((item) => item.ns === "locale")?.value).toEqual({
        preference: "zh-CN",
      });
    },
  );

  test(
    "卸载干净：第一次 dispose 撤销了注册，第二次装起来工具仍在",
    { timeout: 120_000 },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "dsh-timeline-"));
      const first = await bootstrapApplication({
        providers: providersOf(root),
        timeoutMs: 120_000,
      });
      expect(toolNamesOf(first)).toEqual(expect.arrayContaining([...TIMELINE_TOOLS]));
      await first.dispose();
      // 第二次能装起来 = 第一次真的撤销了它注册的一切（注册项不撤销时这里会撞名或读到半死状态）。
      const second = await bootstrapApplication({
        providers: providersOf(root),
        timeoutMs: 120_000,
      });
      onTestFinished(async () => {
        await second.dispose();
        await rm(root, { recursive: true, force: true });
      });
      expect(toolNamesOf(second)).toEqual(expect.arrayContaining([...TIMELINE_TOOLS]));
    },
  );
});
