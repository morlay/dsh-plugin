// 判据：一个类的 `onInit` 里不许同时做「装上游插件」与「登记端点描述」（`mixed-row-responsibility.ts`）。
//
// 咬的错误：`dsh-shell/src/terminal.service.ts` 的 `onInit` 里 `await this.mount(ctx)` 与
// `this.typert.remotes.register(TERMINAL_REMOTE)` 是两件事——前者是 host 能力，后者是 wire 面。
// 混在一个类里之后，「这个域对外暴露了哪些端点」不再有一处可读的答案。
//
// 正反两向都钉：只装插件（host service 的正常形态）绿、只登记端点（wire 行的正常形态）绿、两件一起红。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { findMixedRowViolations } from "../mixed-row-responsibility.ts";

/**
 * 一个类：`onInit` 里跑给定几行。
 * @param className - 类名。
 * @param lines - `onInit` 的方法体。
 * @returns 源码。
 */
function classWith(className: string, lines: readonly string[]): string {
  return [
    "export class " + className + " {",
    "  override async onInit(ctx: unknown): Promise<void> {",
    ...lines.map((line) => "    " + line),
    "  }",
    "}",
  ].join("\n");
}

describe("混合职责：装插件 + 登记端点不许在同一个 onInit", () => {
  test("两件一起 → 红（terminal.service.ts 的形状）", async () => {
    const report = await findMixedRowViolations([
      {
        file: "packages/agent/dsh-shell/src/terminal.service.ts",
        source: classWith("TerminalDefault", [
          "await this.mount(ctx);",
          "this.typert.remotes.register(TERMINAL_REMOTE);",
        ]),
      },
    ]);
    expect(report.violations).toEqual([
      {
        file: "packages/agent/dsh-shell/src/terminal.service.ts",
        className: "TerminalDefault",
        actions: [
          "装上游插件（`this.mount(...)`）",
          "登记端点描述（`typert.remotes.register(...)` / `registerRemoteGroup(...)`）",
        ],
      },
    ]);
  });

  test("只装上游插件 → 绿（host service 的正常形态）", async () => {
    const report = await findMixedRowViolations([
      {
        file: "packages/agent/dsh-probe/src/server/capability.service.ts",
        source: classWith("CapabilityRow", ["await this.mount(ctx, undefined, { tools: this.tools });"]),
      },
    ]);
    expect(report.violations).toEqual([]);
    expect(report.classes, "有 onInit 的类真的被判了").toBe(1);
  });

  test("只登记端点描述 → 绿（wire 行的正常形态）", async () => {
    const report = await findMixedRowViolations([
      {
        file: "packages/agent/dsh-probe/src/server/commands.endpoint.ts",
        source: classWith("CommandEndpointDefault", ["registerRemoteGroup(this.handlers, this);"]),
      },
    ]);
    expect(report.violations).toEqual([]);
  });

  test("没有 onInit 的类不进判据（不计入 classes）", async () => {
    const report = await findMixedRowViolations([
      {
        file: "packages/agent/dsh-probe/src/contract/x.contract.ts",
        source: "export class PlainContract { list(): string { return \"\"; } }",
      },
    ]);
    expect(report).toEqual({ classes: 0, violations: [] });
  });
});
