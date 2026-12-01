// 类型纪律两条判据的自测：白名单语义与面判定的**唯一** home 是 `../rules.ts`，
// 这里按判据逐条断言——想放宽白名单，先改规则再改这里。
import { describe, expect, test } from "@morlay/zephyr/testing";
import {
  baselineVerdict,
  bridgeReason,
  isParentSpecifier,
  isSharedUpstreamFace,
  isSubentryDisciplineExempt,
  isSubentryFaceFile,
  SUBENTRY_BASELINE,
  SUBENTRY_FACES,
  subentryFaceOf,
  isAllowedContractValueEdge,
  isContractOrEndpointFace,
  isTestPath,
  isUpstreamPackageRoot,
  isUtilUpstreamPackage,
  keepReason,
  TYPE_DISCIPLINE_BASELINE,
  UPSTREAM_UTIL_PACKAGES,
} from "../rules.ts";

describe("bridgeReason（双断言白名单）", () => {
  test("装配入口与 cordis 兼容桥命中，理由说得出另一头是什么", () => {
    expect(bridgeReason("packages/zephyr/zephyr/src/bootstrap.ts")).toContain("cordis Context");
    expect(bridgeReason("packages/zephyr/zephyr/src/compat/from-cordis.ts")).toContain(
      "cordis 兼容桥",
    );
  });

  test("rdb 行映射命中：行 / 读回 / 后端 / 迁移文件", () => {
    for (const file of [
      "packages/agent-ex/better-session/src/rdb/log/rows.ts",
      "packages/agent-ex/better-session/src/rdb/read-path.ts",
      "packages/agent-ex/better-session/src/rdb/backend-rdb.ts",
      "packages/agent-ex/better-session/src/rdb/storage-takeover/legacy-domain-migration.ts",
      "packages/agent-ex/better-session/src/rdb/log-import.ts",
    ]) {
      expect(bridgeReason(file), file).toContain("SQL 行");
    }
  });

  test("Electron 边界桥只覆盖 desktop 壳的 app.ts", () => {
    expect(bridgeReason("packages/zephyr-desktop/zephyr-desktop-shell/src/app.ts")).toContain(
      "Electron",
    );
    // 同一个包里的其它文件不是这个桥（main.ts 里的断言要照报）
    expect(
      bridgeReason("packages/zephyr-desktop/zephyr-desktop-shell/src/main.ts"),
    ).toBeUndefined();
    expect(
      bridgeReason("packages/zephyr-desktop/zephyr-desktop-bundle/src/app.ts"),
    ).toBeUndefined();
  });

  test("对话域的 cordis Context 桥只覆盖那一个转换文件", () => {
    expect(bridgeReason("packages/agent/dsh-conversation/src/ui/upstream-context.ts")).toContain(
      "cordis Context",
    );
    // 同一个包里业务代码的**收窄**断言照报：契约读面比上游窄这笔账记在契约面，不靠白名单消化。
    expect(
      bridgeReason("packages/agent/dsh-conversation/src/ui/session-controller.service.ts"),
    ).toBeUndefined();
  });

  test("域内断言不在白名单：rdb/log/repair.ts 与业务服务都要报", () => {
    expect(bridgeReason("packages/agent-ex/better-session/src/rdb/log/repair.ts")).toBeUndefined();
    expect(
      bridgeReason("packages/agent-ex/session-mode/src/session-mode.service.ts"),
    ).toBeUndefined();
    expect(bridgeReason("packages/zephyr/zephyr/src/token.ts")).toBeUndefined();
  });

  test("schemastery 的声明面收窄点只覆盖那一个 testing 文件", () => {
    expect(
      bridgeReason(
        "packages/zephyr/zephyr-ui/src/client/schema-form/testing/schemastery-limits.ts",
      ),
    ).toContain("schemastery");
    // 用例里那些「局部替身」的断言照报：白名单只放行第三方声明面的那一处收窄。
    expect(
      bridgeReason("packages/zephyr/zephyr-ui/src/client/__tests__/editor.spec.tsx"),
    ).toBeUndefined();
  });
  test("同名不同包也认（只按 `src/` 之后那一段判）", () => {
    expect(bridgeReason("packages/agent/dsh-x/src/bootstrap.ts")).toContain("cordis Context");
    expect(bridgeReason("src/bootstrap.ts")).toContain("cordis Context");
  });
});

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
  test("只认上游包根：子路径与其它 scope 不算", () => {
    expect(isUpstreamPackageRoot("@deepseek-ai/dsh-llm")).toBe(true);
    expect(isUpstreamPackageRoot("@deepseek-ai/dsh-llm/types")).toBe(false);
    expect(isUpstreamPackageRoot("@morlay/zephyr")).toBe(false);
  });

  test("白名单当前为空：任何上游包根值边都不放行（先出报告）", () => {
    expect(isAllowedContractValueEdge("@deepseek-ai/dsh-llm")).toBe(false);
    expect(isAllowedContractValueEdge("@deepseek-ai/dsh-brand")).toBe(false);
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

  test("子入口面的基线是正数（0 就该删基线了）", () => {
    expect(SUBENTRY_BASELINE["parent-import"]).toBeGreaterThan(0);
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
describe("基线（只挡增量）", () => {
  test("当前数超出基线 → regressed（判据红）", () => {
    expect(baselineVerdict(173, 172)).toBe("regressed");
    expect(baselineVerdict(57, 56)).toBe("regressed");
  });

  test("等于基线 → ok", () => {
    expect(baselineVerdict(172, 172)).toBe("ok");
  });

  test("低于基线 → improvable（可以下调基线）", () => {
    expect(baselineVerdict(171, 172)).toBe("improvable");
    expect(baselineVerdict(0, 56)).toBe("improvable");
  });

  test("基线常量覆盖每条判据，且都是正数（0 就该删基线了）", () => {
    expect(TYPE_DISCIPLINE_BASELINE["contract-value-edge"]).toBeGreaterThan(0);
    expect(TYPE_DISCIPLINE_BASELINE["double-assertion"]).toBeGreaterThan(0);
    // 测试域是**独立**的一条：分开计数，否则测试域的存量会把生产面的增量淹掉。
    expect(TYPE_DISCIPLINE_BASELINE["double-assertion-test"]).toBeGreaterThan(0);
    expect(TYPE_DISCIPLINE_BASELINE["double-assertion-test"]).not.toBe(
      TYPE_DISCIPLINE_BASELINE["double-assertion"],
    );
  });
});
