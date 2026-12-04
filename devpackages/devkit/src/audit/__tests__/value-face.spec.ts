// 判据：值面三条规则（`value-face.ts`）。
//
// 咬的错误：`ui` 面的 `import { CommandDefinitionId } from "@deepseek-ai/dsh-commands"`——值引上游**包根**，
// 把宿主运行时拖进浏览器 bundle。同一文件里正确的对照是 `/src/brand.ts` 子面（对规则 2 绿、对规则 3 红）——
// **三条规则各自的边界都单独钉**，别只钉一条。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { findValueFaceViolations } from "../value-face.ts";

/**
 * 判一份源码。
 * @param source - 源码。
 * @param file - 仓库相对路径（默认 ui 面）。
 * @returns 违规。
 */
async function judge(source: string, file = "packages/agent/dsh-probe/src/ui/probe.ts") {
  const report = await findValueFaceViolations([{ file, source }]);
  return report.violations;
}

describe("规则 1：dsh-client-ui-* 只许出现在 ui/", () => {
  test("ui 面 → 绿", async () => {
    expect(await judge('import type { X } from "@deepseek-ai/dsh-client-ui-commands/client";')).toEqual([]);
  });

  test("server 面 → 红，并指出它只能住 ui/", async () => {
    const violations = await judge(
      'import { X } from "@deepseek-ai/dsh-client-ui-commands/client";',
      "packages/agent/dsh-probe/src/server/probe.ts",
    );
    expect(violations.map((v) => v.rule)).toEqual(["client-ui-face"]);
    expect(violations[0]?.suggestion).toContain("src/ui/");
  });

  test("**类型位置一律绿**（`import type` / `export type` 擦除，不进产物）", async () => {
    // 这条钉住「规则 1 只看值位置」——防止以后又退回「不区分值/类型」的实现：
    // 那会把 contract 面引用上游 UI 的 props / 服务面类型（契约面正当用法）一起打死。
    for (const file of [
      "packages/agent/dsh-probe/src/contract/probe.contract.ts",
      "packages/agent/dsh-probe/src/endpoint/probe.endpoint.ts",
      "packages/agent/dsh-probe/src/server/probe.ts",
      "packages/agent/dsh-probe/src/probe.service.ts",
    ]) {
      const imported = await judge(
        'import type { UiSessionService } from "@deepseek-ai/dsh-client-ui-session/client";',
        file,
      );
      expect(imported.map((v) => v.rule), file + "（import type）").toEqual([]);
      const exported = await judge(
        'export type { UserTextFacts } from "@deepseek-ai/dsh-client-ui-conversation/client";',
        file,
      );
      expect(exported.map((v) => v.rule), file + "（export type）").toEqual([]);
    }
  });

  test("**适配行豁免**：`fromCordis(上游 UI 插件)` 的实参名 → 绿（与规则 2 同一口径）", async () => {
    // 上游的 client-ui 包里有**函数插件**（`export function apply`），host 侧要用它的逻辑就得挂它；
    // 那种挂载的值引是必需的，与「该搬到 ui/」是两件事。
    const source = [
      'import * as DeliverablesHostPlugin from "@deepseek-ai/dsh-client-ui-deliverables";',
      "export class DeliverablesHostDefault extends fromCordis(DeliverablesHostPlugin) {}",
    ].join("\n");
    expect(await judge(source, "packages/agent/dsh-probe/src/deliverable.service.ts")).toEqual([]);
  });

  test("root（src/ 顶层）与 contract / endpoint 面 → 红（**值**位置）", async () => {
    for (const file of [
      "packages/agent/dsh-probe/src/probe.service.ts",
      "packages/agent/dsh-probe/src/contract/probe.contract.ts",
      "packages/agent/dsh-probe/src/endpoint/probe.endpoint.ts",
    ]) {
      const violations = await judge('import { X } from "@deepseek-ai/dsh-client-ui-commands/client";', file);
      expect(violations.map((v) => v.rule), file).toEqual(["client-ui-face"]);
    }
  });
});

describe("规则 2：ui 面不得值引上游包根", () => {
  test("值引包根 → 红，并指出子面替代", async () => {
    const violations = await judge('import { CommandDefinitionId } from "@deepseek-ai/dsh-commands";');
    expect(violations.map((v) => [v.rule, v.specifier, v.line])).toEqual([
      ["package-root", "@deepseek-ai/dsh-commands", 1],
    ]);
    expect(violations[0]?.suggestion).toContain("/types");
    expect(violations[0]?.suggestion).toContain("/contract");
  });

  test("`import type` → 绿（擦除，不进产物）", async () => {
    expect(await judge('import type { CommandResult } from "@deepseek-ai/dsh-commands";')).toEqual([]);
  });

  test("子面说明符 → 绿（`/types` / `/client` / `/remote` / `/src/x.ts`）", async () => {
    for (const specifier of [
      "@deepseek-ai/dsh-commands/types",
      "@deepseek-ai/dsh-llm/remote",
      "@deepseek-ai/dsh-commands/src/registry.ts",
    ]) {
      expect(await judge('import { X } from "' + specifier + '";')).toEqual([]);
    }
  });

  test("**白名单包**（dsh-brand 是零依赖纯函数包）值引包根 → 绿", async () => {
    expect(await judge('import { brandString } from "@deepseek-ai/dsh-brand";')).toEqual([]);
  });

  test("`fromCordis(上游插件)` 的实参名 → 绿（适配行，值引必需）", async () => {
    const source = [
      'import * as ProbePlugin from "@deepseek-ai/dsh-probe-host";',
      "export class ProbeDefault extends fromCordis(ProbePlugin) {}",
    ].join("\n");
    expect(await judge(source)).toEqual([]);
  });

  test("同一个名字没进 fromCordis 实参 → 仍然红（豁免只认适配行，不认名字）", async () => {
    const source = [
      'import * as ProbePlugin from "@deepseek-ai/dsh-probe-host";',
      "export const plugin = ProbePlugin;",
    ].join("\n");
    expect((await judge(source)).map((v) => v.rule)).toEqual(["package-root"]);
  });

  test("框架层是上游 client 包的唯一本地承载者 → 整棵豁免", async () => {
    expect(
      await judge(
        'import { X } from "@deepseek-ai/dsh-client-ui-commands";',
        "packages/zephyr/zephyr-app/src/client/remote/remote.service.ts",
      ),
    ).toEqual([]);
  });

  test("server / endpoint 面不归规则 2 管（它们本来就能值引上游）", async () => {
    expect(
      await judge(
        'import { CommandDefinitionId } from "@deepseek-ai/dsh-commands";',
        "packages/agent/dsh-probe/src/server/probe.ts",
      ),
    ).toEqual([]);
  });
});

describe("规则 3：src/brand.ts 只许出现在 contract/", () => {
  test("contract 面 → 绿（唯一家）", async () => {
    expect(
      await judge(
        'export { CommandId } from "@deepseek-ai/dsh-commands/src/brand.ts";',
        "packages/agent/dsh-probe/src/contract/command-entry.ts",
      ),
    ).toEqual([]);
  });

  test("root / ui / server / endpoint 面 → 红，提示改从 `<pkg>/contract` 取", async () => {
    for (const file of [
      "packages/agent/dsh-probe/src/probe.service.ts",
      "packages/agent/dsh-probe/src/ui/probe.ts",
      "packages/agent/dsh-probe/src/server/probe.ts",
      "packages/agent/dsh-probe/src/endpoint/probe.endpoint.ts",
    ]) {
      const violations = await judge('import { CommandId } from "@deepseek-ai/dsh-commands/src/brand.ts";', file);
      expect(violations.map((v) => v.rule), file).toEqual(["brand"]);
      expect(violations[0]?.suggestion, file).toContain("@morlay/<pkg>/contract");
    }
  });

  test("**同一条说明符在规则 2 下是绿的**（子面），只在规则 3 下红——两条规则的边界", async () => {
    const violations = await judge('import { CommandId } from "@deepseek-ai/dsh-commands/src/brand.ts";');
    expect(violations.map((v) => v.rule)).toEqual(["brand"]);
  });
});
