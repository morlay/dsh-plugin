// 判据 D（**用了但没声明**）的判据面：四条反证 + 说明符过滤。
//
// 反面那条（「声明未用」）已经有判据；这一条管的是它的**反面**：`import` 了却没在对应区段声明。
// 四条反证分别对应「测试随手 import」「生产用 devDep」「声明齐全」「`import type` 也算」——
// 缺任意一条，这条判据就会在某一类真实改动上闭嘴。
import { describe, expect, test } from "vitest";
import { isExternalSpecifier, isTestSource, undeclaredUsesOf, type UseOf } from "../rules.ts";

/** 一份依赖清单的三个区段。 */
const SECTIONS = {
  dependencies: ["@morlay/dsh-session"],
  devDependencies: ["vitest", "@morlay/dsh-session-persistence"],
  peerDependencies: ["@deepseek-ai/cordis"],
};

/** 一处引用。 */
const useOf = (file: string, specifier: string): UseOf => ({
  file,
  specifier,
  line: 1,
  text: "import ... from " + JSON.stringify(specifier) + ";",
});

describe("undeclaredUsesOf", () => {
  test("测试文件 import 上游包、`devDependencies` 没声明 → 红", () => {
    const hits = undeclaredUsesOf({
      self: "@morlay/dsh-shell",
      sections: SECTIONS,
      uses: [useOf("src/__tests__/shell.spec.ts", "@deepseek-ai/dsh-llm")],
    });
    expect(hits.map((hit) => hit.name + "  " + hit.problem)).toEqual([
      "@deepseek-ai/dsh-llm  没声明（测试文件要 devDependencies）",
    ]);
  });
  test("生产文件用了只声明在 `devDependencies` 的包 → 红（装发布包的人解析不到）", () => {
    const hits = undeclaredUsesOf({
      self: "@morlay/dsh-shell",
      sections: SECTIONS,
      uses: [useOf("src/server/session.service.ts", "@morlay/dsh-session-persistence")],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.problem).toContain("只声明在 devDependencies");
  });
  test("声明齐全 → 绿", () => {
    const hits = undeclaredUsesOf({
      self: "@morlay/dsh-shell",
      sections: SECTIONS,
      uses: [
        useOf("src/server/session.service.ts", "@morlay/dsh-session"),
        useOf("src/server/context.ts", "@deepseek-ai/cordis"),
        useOf("src/__tests__/shell.spec.ts", "vitest"),
        useOf("src/testing/context.ts", "@morlay/dsh-session-persistence"),
      ],
    });
    expect(hits).toEqual([]);
  });
  test("`import type` 也算：类型边照样建立认知耦合（与 owner 判据同口径）", () => {
    const hits = undeclaredUsesOf({
      self: "@morlay/dsh-shell",
      sections: SECTIONS,
      uses: [useOf("src/contract/shell.contract.ts", "@deepseek-ai/dsh-plan-mode")],
    });
    expect(hits.map((hit) => hit.name)).toEqual(["@deepseek-ai/dsh-plan-mode"]);
  });
  test("`@types/<x>` 在清单里：裸 import `<x>` 视同已声明（TS 的解析规则本身）", () => {
    const hits = undeclaredUsesOf({
      self: "@morlay/zephyr-ui",
      sections: { dependencies: [], devDependencies: ["@types/mdast"], peerDependencies: [] },
      uses: [useOf("src/client/reference.ts", "mdast")],
    });
    expect(hits).toEqual([]);
  });
  test("反过来不放行：`@types/x` 不替别的包找理由", () => {
    const hits = undeclaredUsesOf({
      self: "@morlay/zephyr-ui",
      sections: { dependencies: [], devDependencies: ["@types/mdast"], peerDependencies: [] },
      uses: [useOf("src/client/reference.ts", "mdast-util-gfm")],
    });
    expect(hits.map((hit) => hit.name)).toEqual(["mdast-util-gfm"]);
  });
  test("同一个包在多处缺声明：一条结论，证据全列", () => {
    const hits = undeclaredUsesOf({
      self: "@morlay/dsh-shell",
      sections: SECTIONS,
      uses: [
        useOf("src/__tests__/a.spec.ts", "@deepseek-ai/dsh-llm/typert"),
        useOf("src/__tests__/b.spec.ts", "@deepseek-ai/dsh-llm"),
      ],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.uses).toHaveLength(2);
  });
});

describe("isTestSource", () => {
  test("`__tests__` 与 `src/testing` 都算测试代码", () => {
    expect(isTestSource("src/__tests__/a.spec.ts")).toBe(true);
    expect(isTestSource("src/testing/context.ts")).toBe(true);
    expect(isTestSource("src/server/a.ts")).toBe(false);
  });
});

describe("isExternalSpecifier", () => {
  test("不产生声明义务的都不判", () => {
    for (const specifier of [
      "node:fs",
      "./a.ts",
      "../b/c.ts",
      "#internal",
      "virtual:my-module",
      "data:text/plain,x",
    ]) {
      expect(isExternalSpecifier(specifier, "@morlay/dsh-shell")).toBe(false);
    }
  });
  test("自引用不判：它是包自己的出口，不是外部依赖", () => {
    expect(isExternalSpecifier("@morlay/dsh-shell/contract", "@morlay/dsh-shell")).toBe(false);
  });
  test("上游包与工作区包都判", () => {
    expect(isExternalSpecifier("@deepseek-ai/dsh-llm", "@morlay/dsh-shell")).toBe(true);
    expect(isExternalSpecifier("@morlay/dsh-session/server", "@morlay/dsh-shell")).toBe(true);
  });
});
