// `ToolGuidance` 的 `groups` 开关：**预处理**恒开，**用法分组**由部署选。
//
// 判据是两件互不牵连的事：
// 1. 汉化（工具描述换一行中文 + 剥参数说明）在任何配置下都做；
// 2. `groups: false` 时不注入组正文（那条路会改 system 前缀，逐 token 计费与缓存都受影响）。
//
// 用**真的 skill 注册表**（`SkillDefault` 单行）而不是整份 `provideSkill()`：需要真依赖链
// （working-directory → fs → 沙箱 → subprocess）的是**来源行**（`SkillFilesystem`），不是注册表本身。
// 替掉注册表会让「注册了什么」这个判据读到自己造的数组——那正是本 spec 要判的东西。
import { defineTool } from "@morlay/dsh-agent/contract";
import { ToolRegistrations, ToolRegistry } from "@morlay/dsh-agent";
import { provideAgent } from "@morlay/dsh-agent";
import { provideSession, provideSessionProjection } from "@morlay/dsh-session/server";
import { Skill, SkillDefault } from "@morlay/dsh-skill";
import {
  bootstrapApplication,
  configure,
  inject,
  Injectable,
  type App,
  type OnInit,
} from "@morlay/zephyr";
import { AppEnv, RemoteHandlersDefault } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { tempDataRoot } from "./support/session-mode-providers.ts";
import { ToolGuidance } from "@morlay/session-mode";
import { provideSessionMode } from "@morlay/session-mode";
import { describe, expect, test } from "@morlay/session-mode/testing";
import { onTestFinished } from "vitest";

/**
 * 一条带英文描述的工具：汉化之后描述变中文。
 *
 * 用 `web_search`（`web-access` 组，`injection: "on-demand"`）而不是 `read`：
 * 任何组都不在技能注册表里（`init` 组的正文常驻注入，其余组由 `describe_tool` 现取），
 * 用 `init` 组验「注册表里有 `tool-group-*`」永远得到 0，看不出注册表到底有没有被写过。
 */
function webSearchTool() {
  return defineTool({
    name: "web_search",
    description: "Search the web.",
    parameters: { query: { type: "string", description: "Search query" } },
    output: { schema: { type: "string" }, render: () => [] },
    execute: async () => "ok",
  });
}

/**
 * 在**装配期**就把 `web_search` 注册进全局注册表。
 *
 * 组正文是否注入的判据是「组里有没有工具在场」。晚注册（MCP 连上、skill 重载）那一档由本行跟
 * `tools/change` 补——下面第二条用例钉的正是它。
 */
@Injectable()
export class SeedTools implements OnInit {
  private readonly tools = inject(ToolRegistry);

  onInit(): void {
    this.tools.register(webSearchTool());
  }
}

/** 起一份装配；`groups` 显式给时才覆盖 `ToolGuidance` 的默认。 */
async function boot(groups?: boolean): Promise<App> {
  const app = await bootstrapApplication({
    providers: [
      ...provideSession(),
      ...provideSessionProjection(),
      ...provideAgent(),
      // 真注册表（上游 `SkillRegistry` 的接管行）：注册/快照语义照真跑。
      SkillDefault,
      SeedTools,
      RemoteHandlersDefault,
      // 数据根是部署值：模式行**必需**注入 `AppEnv`，headless 装配也一样要装一条。
      { provide: AppEnv, useValue: createTestingAppEnv({ root: tempDataRoot() }) },
      ...(groups === undefined
        ? provideSessionMode()
        : provideSessionMode(configure(ToolGuidance, { groups }))),
    ],
    timeoutMs: 30_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

/**
 * 技能注册表里 `tool-group-*` 的名字（从**真注册表**读）。
 * @param app - 装配好的应用。
 * @returns 名字以 `tool-group-` 开头的那些（应为空）。
 */
async function groupSkillNames(app: App): Promise<string[]> {
  const skills = await app.get(Skill).list();
  return skills.map((skill) => skill.name).filter((name) => name.startsWith("tool-group-"));
}

describe("ToolGuidance 的 groups 开关", () => {
  test("组说明不在技能注册表里（只由 describe_tool 按组返回）", async () => {
    const app = await boot();
    // 先证明**读面是活的**：往真注册表塞一条再读回来。
    // 否则「注册表里没有 tool-group-*」是个白断——注册表哪怕整个坏掉，它也是空的。
    const unregister = app.get(Skill).register({
      name: "probe-skill",
      description: "探针",
      content: "探针正文",
      source: "runtime",
    });
    expect(
      (await app.get(Skill).list()).map((skill) => skill.name),
      "注册表读面必须先活着",
    ).toContain("probe-skill");
    unregister();
    expect(await groupSkillNames(app)).toEqual([]);
  });

  test("groups: false：注册表里同样没有工具组条目，但汉化照做", async () => {
    const app = await boot(false);
    expect(await groupSkillNames(app)).toEqual([]);
    const definition = app
      .get(ToolRegistrations)
      .getAll()
      .find((tool) => tool.name === "web_search");
    expect(definition?.description).toContain("联网搜索");
  });

  test("晚注册的工具也一样：组说明走 describe_tool，注册表仍是空的", async () => {
    const app = await boot();
    app.get(ToolRegistry).register(
      defineTool({
        name: "read_mcp_resource",
        description: "Read an MCP resource.",
        parameters: { uri: { type: "string" } },
        output: { schema: { type: "string" }, render: () => [] },
        execute: async () => "ok",
      }),
    );

    // 晚注册（MCP 重连 / skill 重载）也不会向技能注册表添加条目。
    expect(await groupSkillNames(app)).toEqual([]);
  });
});
