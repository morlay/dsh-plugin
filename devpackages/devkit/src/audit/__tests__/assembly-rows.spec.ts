// 上游装配差集的判据（`assembly-rows.ts`）：抽行、规范化、算差集三个方向。
//
// **反向那条是本文件存在的理由**：上游装了一行而我们没有，必须出现在「遗漏候选」里；被 `without` 摘掉的，
// 必须出现在「被 without 掉的」而不是遗漏里——两个方向都错一次，这份报告就没有人看。
import { describe, expect, test } from "vitest";
import {
  assemblyGapOf,
  capabilityOf,
  layerOf,
  pluginRowsOf,
  stripTrailingComment,
  type OurAssembly,
  type UpstreamRow,
} from "../assembly-rows.ts";

/** YAML 的两种引号（测试夹具里要造引号形态，又不想让本文件自己被引号绕进去）。 */
const Q = String.fromCharCode(39);
const DQ = String.fromCharCode(34);

/** 一段形态齐全的 patch：顶层行、`cordis:group` 的嵌套行、`config` 里的同名字段、尾注释、缺 id 的行。 */
const PATCH = [
  "# 注释行不进结果",
  "- insert:",
  "    - id: tool-fs",
  "      name: " + Q + "@deepseek-ai/dsh-tool-fs" + Q + "  # 尾注释",
  "      config:",
  "        name: 配置字段也叫 name，但它不是一行",
  "",
  "    - id: optional-terminals",
  "      name: cordis:group",
  "      group: true",
  "      config:",
  "        - id: terminal-registry",
  "          name: " + DQ + "@deepseek-ai/dsh-terminal" + DQ,
  "        - name: " + Q + "@deepseek-ai/dsh-terminal-panel" + Q,
  "",
  "    - name: " + Q + "@deepseek-ai/dsh-tool-bash" + Q,
].join("\n");

describe("pluginRowsOf", () => {
  test("只收列表项 mapping 的 name：config 里的同名字段不是行", () => {
    expect(pluginRowsOf(PATCH).map((row) => row.name)).toEqual([
      "@deepseek-ai/dsh-tool-fs",
      "cordis:group",
      "@deepseek-ai/dsh-terminal",
      "@deepseek-ai/dsh-terminal-panel",
      "@deepseek-ai/dsh-tool-bash",
    ]);
  });
  test("id 跟着同一行的 mapping 走（缺 id 的行留空串）", () => {
    expect(pluginRowsOf(PATCH).map((row) => row.id)).toEqual([
      "tool-fs",
      "optional-terminals",
      "terminal-registry",
      "",
      "",
    ]);
  });
  test("引号只在值的外层，# 在引号里不算注释", () => {
    expect(stripTrailingComment("name: " + DQ + "a#b" + DQ + "  # 真注释")).toBe(
      "name: " + DQ + "a#b" + DQ,
    );
  });
});

describe("capabilityOf", () => {
  test("去 scope、去子路径；内建名原样", () => {
    expect(capabilityOf("@deepseek-ai/dsh-tool-fs")).toBe("dsh-tool-fs");
    expect(capabilityOf("@deepseek-ai/dsh-plugin-manager/tools")).toBe("dsh-plugin-manager");
    expect(capabilityOf("cordis:group")).toBe("cordis:group");
  });
  test("两边的 scope 不同不影响「是同一件事」", () => {
    expect(capabilityOf("@morlay/dsh-shell")).toBe(capabilityOf("@deepseek-ai/dsh-shell"));
  });
});

describe("layerOf", () => {
  test("取 bundle 身份的第一段", () => {
    expect(layerOf("bundle/base")).toBe("bundle");
    expect(layerOf("experimental/im-bundle")).toBe("experimental");
  });
});

/** 一条上游行。 */
const upstreamRowOf = (bundle: string, name: string, id = ""): UpstreamRow => ({
  bundle,
  id,
  name,
  capability: capabilityOf(name),
});

/** 我们的装配：`rows` 是装上的能力，`removed` 是被 `without` 摘掉的。 */
const OURS: OurAssembly = {
  rows: [{ capability: "dsh-tool-fs", source: "@morlay/dsh-sandbox" }],
  removed: [{ row: "class:SandboxDefault", pkg: "@morlay/dsh-sandbox", capability: "dsh-sandbox" }],
  unknown: [],
};

/** 没有例外表。 */
const NO_EXCEPTION = { exceptedBundles: new Set<string>(), exceptedRows: new Set<string>() };

describe("assemblyGapOf", () => {
  const upstream = [
    upstreamRowOf("bundle/base", "@deepseek-ai/dsh-tool-fs", "tool-fs"),
    upstreamRowOf("bundle/base", "@deepseek-ai/dsh-plan-mode", "plan-mode"),
    upstreamRowOf("bundle/web-app", "@deepseek-ai/dsh-plan-mode", "plan-mode"),
  ];

  test("上游有、我们没有 → 遗漏；同一个能力跨 bundle 合并成一条", () => {
    const gap = assemblyGapOf({ upstream, ours: OURS, ...NO_EXCEPTION });
    expect(gap.missing.map((row) => row.capability)).toEqual(["dsh-plan-mode"]);
    expect(gap.missing[0]?.bundles).toEqual(["bundle/base", "bundle/web-app"]);
  });
  test("我们有、上游没有 → 额外（只列出，不判断）", () => {
    const rows = [...OURS.rows, { capability: "session-rdb", source: "@morlay/session-rdb" }];
    const gap = assemblyGapOf({ upstream, ours: { ...OURS, rows }, ...NO_EXCEPTION });
    expect(gap.extra.map((row) => row.capability)).toEqual(["session-rdb"]);
  });
  test("整包例外：那个 bundle 的行不进遗漏", () => {
    const gap = assemblyGapOf({
      upstream,
      ours: OURS,
      exceptedBundles: new Set(["bundle/base", "bundle/web-app"]),
      exceptedRows: new Set(),
    });
    expect(gap.missing).toEqual([]);
  });
  test("行级例外：那个能力不进遗漏", () => {
    const gap = assemblyGapOf({
      upstream,
      ours: OURS,
      exceptedBundles: new Set(),
      exceptedRows: new Set(["dsh-plan-mode"]),
    });
    expect(gap.missing).toEqual([]);
  });
  test("被 without 摘掉的一行进 removed，不进遗漏", () => {
    const gap = assemblyGapOf({
      upstream: [...upstream, upstreamRowOf("bundle/base", "@deepseek-ai/dsh-sandbox")],
      ours: OURS,
      ...NO_EXCEPTION,
    });
    expect(gap.removed.map((row) => row.row)).toEqual(["class:SandboxDefault"]);
    expect(gap.missing.some((row) => row.capability === "dsh-sandbox")).toBe(false);
  });
});
