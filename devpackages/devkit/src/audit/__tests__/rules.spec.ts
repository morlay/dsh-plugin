// 类型纪律判据的自测：面判定与白名单语义的**唯一** home 是 `../rules.ts`，
// 这里按判据逐条断言——想放宽白名单，先改规则再改这里。
import { describe, expect, test } from "@morlay/zephyr/testing";
import {
  isArchitectureInversion,
  isFrameworkGroup,
  isParentSpecifier,
  isSharedUpstreamFace,
  isSourceReuseAllowed,
  isUpstreamSourceSpecifier,
  isUpperLayerGroup,
  isSubentryDisciplineExempt,
  isSubentryFaceFile,
  SUBENTRY_FACES,
  subentryFaceOf,
  CONTRACT_ONLY_FACES,
  contractOnlyFaceOf,
  isContractOrEndpointFace,
  isForbiddenFaceEdge,
  isTestPath,
  isUpstreamSpecifier,
  isBackendOnlyUpstreamSpecifier,
  isNodeBuiltinSpecifier,
  isUtilUpstreamPackage,
  keepReason,
  UPSTREAM_UTIL_PACKAGES,
  upstreamFaceOfSource,
} from "../rules.ts";

describe("面判定", () => {
  test("契约 / 端点面", () => {
    expect(isContractOrEndpointFace("packages/agent/dsh-x/src/contract/a.contract.ts")).toBe(true);
    expect(isContractOrEndpointFace("packages/agent/dsh-x/src/endpoint/b.ts")).toBe(true);
    expect(isContractOrEndpointFace("packages/agent/dsh-x/src/ui/c.ts")).toBe(false);
    expect(isContractOrEndpointFace("packages/agent/dsh-x/src/server/d.ts")).toBe(false);
    expect(isContractOrEndpointFace("packages/agent/dsh-x/src/contracts/e.ts")).toBe(false);
  });

  test("Windows 风格路径同样命中", () => {
    expect(isContractOrEndpointFace("packages\\agent\\dsh-x\\src\\contract\\a.ts")).toBe(true);
  });

  test("测试判定只认 __tests__ 目录（`src/testing/**` 是生产面）", () => {
    expect(isTestPath("packages/agent/dsh-x/src/__tests__/a.spec.ts")).toBe(true);
    expect(isTestPath("packages/agent/dsh-session/src/testing/log.ts")).toBe(false);
  });
});

describe("契约面的值边判定", () => {
  test("上游包根与子路径同等对待，其它 scope 不算", () => {
    expect(isUpstreamSpecifier("@deepseek-ai/dsh-llm")).toBe(true);
    expect(isUpstreamSpecifier("@deepseek-ai/dsh-llm/types")).toBe(true);
    expect(isUpstreamSpecifier("@deepseek-ai/dsh-llm/remote")).toBe(true);
    expect(isUpstreamSpecifier("@morlay/zephyr")).toBe(false);
    expect(isUpstreamSpecifier("@deepseek-ai/")).toBe(false);
  });
});

describe("面入口纪律 + 面矩阵（`rules.ts` 的 `FACE_EDGES`）", () => {
  test("受约束的面是 ui / client / endpoint / contract", () => {
    expect(CONTRACT_ONLY_FACES).toEqual(["ui", "client", "endpoint", "contract"]);
    expect(contractOnlyFaceOf("packages/agent/dsh-x/src/ui/a.ts")).toBe("ui");
    expect(contractOnlyFaceOf("packages/agent/dsh-x/src/client/a.ts")).toBe("client");
    expect(contractOnlyFaceOf("packages/agent/dsh-x/src/endpoint/b/c.ts")).toBe("endpoint");
    expect(contractOnlyFaceOf("packages\\agent\\dsh-x\\src\\contract\\a.ts")).toBe("contract");
    expect(contractOnlyFaceOf("packages/agent/dsh-x/src/server/a.ts")).toBeUndefined();
  });

  // 矩阵的每一格都钉在这里：改判据必须先改这张表（出处见 `rules.ts` 的注释）。
  test("矩阵：ui/client/compat/endpoint 可以到 contract 与 endpoint，contract 不到 endpoint", () => {
    for (const face of ["ui", "client", "compat", "endpoint"]) {
      expect(isForbiddenFaceEdge(face, "contract"), face).toBe(false);
      expect(isForbiddenFaceEdge(face, "server"), face).toBe(true);
      expect(isForbiddenFaceEdge(face, "root"), face).toBe(true);
    }
    expect(isForbiddenFaceEdge("ui", "endpoint")).toBe(false);
    expect(isForbiddenFaceEdge("contract", "endpoint")).toBe(true);
    expect(isForbiddenFaceEdge("contract", "root")).toBe(true);
    // `server` 可以够包根与 endpoint（`*.provide.ts` 装配、`*EndpointDefault extends 契约类`）。
    expect(isForbiddenFaceEdge("server", "root")).toBe(false);
    expect(isForbiddenFaceEdge("server", "endpoint")).toBe(false);
    // `server → ui` 必须是违规（这条以前因为 `faceOf` 的 bug 一条都命中不了）。
    expect(isForbiddenFaceEdge("server", "ui")).toBe(true);
  });
});

describe("keepReason 冒烟（别让规则文件的两段互相踩）", () => {
  const base = {
    self: "@morlay/x",
    used: new Set<string>(),
    scripts: "",
    manifest: "",
    siblings: new Set<string>(),
  };

  test("源码里 import 了的保留", () => {
    expect(keepReason({ ...base, name: "@local/y", used: new Set(["@local/y"]) })).toBeDefined();
  });

  test("什么都没用到就能删", () => {
    expect(keepReason({ ...base, name: "@local/z" })).toBeUndefined();
  });
});

describe("子入口面（相对导入纪律）", () => {
  test("面判定认五个子入口面", () => {
    for (const face of ["ui", "client", "server", "compat", "testing"]) {
      expect(SUBENTRY_FACES).toContain(face);
      expect(isSubentryFaceFile("packages/agent/dsh-x/src/" + face + "/index.ts"), face).toBe(true);
      expect(subentryFaceOf("packages/agent/dsh-x/src/" + face + "/a/b.ts"), face).toBe(face);
    }
    expect(isSubentryFaceFile("src/testing/index.ts")).toBe(true);
    // 不是子入口面的目录
    expect(isSubentryFaceFile("packages/zephyr/zephyr/src/index.ts")).toBe(false);
    expect(isSubentryFaceFile("packages/zephyr/zephyr/src/contract/index.ts")).toBe(false);
    // 名字像但不是那个目录
    expect(isSubentryFaceFile("packages/zephyr/zephyr/src/compatibility/x.ts")).toBe(false);
    expect(isSubentryFaceFile("packages/zephyr/zephyr/src/ui-kit/x.ts")).toBe(false);
  });

  test("Windows 风格路径同样命中", () => {
    expect(isSubentryFaceFile("packages\\zephyr\\zephyr\\src\\compat\\x.ts")).toBe(true);
  });

  test("只认往父目录走的说明符", () => {
    expect(isParentSpecifier("../index.ts")).toBe(true);
    expect(isParentSpecifier("../../client/x.ts")).toBe(true);
    expect(isParentSpecifier("..")).toBe(true);
    expect(isParentSpecifier("./index.ts")).toBe(false);
    expect(isParentSpecifier("@morlay/zephyr")).toBe(false);
    expect(isParentSpecifier("@morlay/zephyr/compat")).toBe(false);
  });
});

describe("子入口面纪律的豁免（`__tests__` 与发布出去的测试装配面）", () => {
  test("用例目录与 `src/testing/**` 豁免", () => {
    expect(isSubentryDisciplineExempt("packages/agent/dsh-x/src/__tests__/a.spec.ts")).toBe(true);
    expect(isSubentryDisciplineExempt("packages/zephyr/zephyr-app/src/testing/full-app.ts")).toBe(
      true,
    );
    expect(
      isSubentryDisciplineExempt("packages\\zephyr\\zephyr-app\\src\\testing\\mock-host.ts"),
    ).toBe(true);
  });

  // 反向：名字像但不是那个目录，以及面里的业务代码，都要照判（豁免不能长成「整条规则不报」）。
  test("业务面照判：`src/client/**` / 名字像的 `src/testings/**` 都不豁免", () => {
    expect(isSubentryDisciplineExempt("packages/zephyr/zephyr-app/src/client/typert/x.ts")).toBe(
      false,
    );
    expect(isSubentryDisciplineExempt("packages/agent/dsh-x/src/testings/a.ts")).toBe(false);
    expect(isSubentryDisciplineExempt("packages/agent/dsh-x/src/testing.ts")).toBe(false);
  });
});

describe("唯一化的 owner 口径（值导入方才算）", () => {
  test("没有面的纯 util 上游包豁免，理由不是空的", () => {
    expect(isUtilUpstreamPackage("@deepseek-ai/dsh-home-paths")).toBe(true);
    expect(UPSTREAM_UTIL_PACKAGES.get("@deepseek-ai/dsh-home-paths")).toContain("无状态");
    // 反向：插件包有面，不能借这条溜掉。
    expect(isUtilUpstreamPackage("@deepseek-ai/dsh-api-session-controller")).toBe(false);
  });

  test("`/remote` 是声明面（多值登记），其它面照判", () => {
    expect(isSharedUpstreamFace("remote")).toBe(true);
    expect(isSharedUpstreamFace("host")).toBe(false);
    expect(isSharedUpstreamFace("client")).toBe(false);
    expect(isSharedUpstreamFace("types")).toBe(false);
  });
});

describe("没有数字基线", () => {
  // 2026-11 的决定：判据只有「0 = 通过」一种形态，存量债不许用基线合法化。这条机制曾经为子入口面
  // 跨面相对导入存在，清到 0 之后它自己就成了「一直有 0 处」的空壳，所以连常量与比对函数一起删。
  // 数字基线与具名豁免一起删了：判据只有「0 = 通过」。这条用例钉住「别再把它加回来」——
  // 加回来时 `rules.ts` 会重新导出那类常量，导出面一看就知道。
  test("规则面的导出里没有任何豁免 / 基线常量", async () => {
    const rules: Record<string, unknown> = await import("../rules.ts");
    const suspicious = Object.keys(rules).filter((name) =>
      // 拆开写：这条用例自己不该被「搜常量名」的 grep 当成命中（判据要求 0 命中）。
      /BASE[N]LINE|EXE[M]PT|PEND[I]NG/u.test(name),
    );
    expect(suspicious).toEqual([]);
  });
});

describe("前后端友好（契约 / 端点面：前端装不了的东西一律不许出现）", () => {
  // 反向：类型形态也算——`import type` 不建绑定，但类型面贴宿主就说明这一面设计上依赖宿主。
  test("`node:` 内置模块（任何形态）", () => {
    expect(isNodeBuiltinSpecifier("node:fs")).toBe(true);
    expect(isNodeBuiltinSpecifier("node:fs/promises")).toBe(true);
    expect(isNodeBuiltinSpecifier("node:sqlite")).toBe(true);
    expect(isNodeBuiltinSpecifier("fs")).toBe(false);
    expect(isNodeBuiltinSpecifier("@deepseek-ai/dsh-fs")).toBe(false);
  });

  // 前缀匹配的口径钉在这里：`<prefix>` / `<prefix>/*` / `<prefix>-*` 都算；不相邻的名字不许误伤。
  test("后端专属上游包按前缀认（新增后端专属包要补进这张单子）", () => {
    expect(isBackendOnlyUpstreamSpecifier("@deepseek-ai/dsh-subprocess-local")).toBe(true);
    expect(isBackendOnlyUpstreamSpecifier("@deepseek-ai/dsh-subprocess/local")).toBe(true);
    expect(isBackendOnlyUpstreamSpecifier("@deepseek-ai/dsh-native-sqlite")).toBe(true);
    expect(isBackendOnlyUpstreamSpecifier("@deepseek-ai/dsh-shell-env")).toBe(true);
    expect(isBackendOnlyUpstreamSpecifier("@deepseek-ai/cordis")).toBe(true);
    expect(isBackendOnlyUpstreamSpecifier("@deepseek-ai/cordis-plugin-loader")).toBe(true);
    expect(isBackendOnlyUpstreamSpecifier("@deepseek-ai/dsh-llm")).toBe(false);
    expect(isBackendOnlyUpstreamSpecifier("@deepseek-ai/dsh-shellish")).toBe(false);
  });
});
describe("上游复用的两条口径（按层）", () => {
  // 层按 `packages/<组>/` 判，不按包名前缀：`zephyr-desktop` 是桌面壳（框架层的上层消费方），
  // `boot`（`dsh-oxc-node`）是框架的加载器，都不是框架层；也都不是「上层三层」。
  test("框架组只有 `zephyr`；上层只有 agent / agent-ex / dsh-bundle", () => {
    expect(isFrameworkGroup("zephyr")).toBe(true);
    expect(isFrameworkGroup("zephyr-desktop")).toBe(false);
    expect(isFrameworkGroup("agent")).toBe(false);
    expect(isUpperLayerGroup("agent")).toBe(true);
    expect(isUpperLayerGroup("agent-ex")).toBe(true);
    expect(isUpperLayerGroup("dsh-bundle")).toBe(true);
    expect(isUpperLayerGroup("boot")).toBe(false);
    expect(isUpperLayerGroup("zephyr")).toBe(false);
  });

  test("`/src/*` 的允许条件按层：框架组无条件，其他组只在上游没给出口面时", () => {
    expect(isUpstreamSourceSpecifier("@deepseek-ai/dsh-scope/src/index.ts")).toBe(true);
    expect(isUpstreamSourceSpecifier("@deepseek-ai/dsh-scope/client")).toBe(false);
    expect(isUpstreamSourceSpecifier("@deepseek-ai/dsh-scope")).toBe(false);
    expect(isUpstreamSourceSpecifier("@morlay/dsh-auth/src/index.ts")).toBe(false);
    expect(isSourceReuseAllowed({ group: "zephyr", upstreamHasExportFace: true })).toBe(true);
    expect(isSourceReuseAllowed({ group: "zephyr", upstreamHasExportFace: false })).toBe(true);
    expect(isSourceReuseAllowed({ group: "agent", upstreamHasExportFace: false })).toBe(true);
    expect(isSourceReuseAllowed({ group: "agent", upstreamHasExportFace: true })).toBe(false);
    expect(isSourceReuseAllowed({ group: "agent-ex", upstreamHasExportFace: true })).toBe(false);
  });

  test("源码子路径归到它的面：`src/<面>/**` → 那个面，其余 → 包根面", () => {
    expect(upstreamFaceOfSource("client/sessions/service.ts")).toBe("client");
    expect(upstreamFaceOfSource("types.ts")).toBe("types");
    expect(upstreamFaceOfSource("index.ts")).toBe("host");
    expect(upstreamFaceOfSource("brand.ts")).toBe("host");
    expect(upstreamFaceOfSource("commands.ts")).toBe("host");
    expect(upstreamFaceOfSource("")).toBe("host");
  });

  test("架构倒置：只有「框架层 → 上层」算", () => {
    expect(isArchitectureInversion({ fromGroup: "zephyr", toGroup: "agent" })).toBe(true);
    expect(isArchitectureInversion({ fromGroup: "zephyr", toGroup: "agent-ex" })).toBe(true);
    expect(isArchitectureInversion({ fromGroup: "zephyr", toGroup: "dsh-bundle" })).toBe(true);
    expect(isArchitectureInversion({ fromGroup: "zephyr", toGroup: "zephyr" })).toBe(false);
    expect(isArchitectureInversion({ fromGroup: "zephyr", toGroup: "boot" })).toBe(false);
    expect(isArchitectureInversion({ fromGroup: "agent", toGroup: "zephyr" })).toBe(false);
    expect(isArchitectureInversion({ fromGroup: "zephyr-desktop", toGroup: "agent" })).toBe(false);
  });
});