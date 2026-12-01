// `{DSH_HOME}/sandbox.toml` 的读取：合法文件 / 文件缺失 / 坏文件 / 字段不认识。
//
// 判据是「坏配置不阻断启动」：四种坏法一个口径——整份配置按"没有规则"处理，宿主照常起来。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { loadRules } from "./support/fake-sandbox-file.ts";

describe("sandbox.toml", () => {
  test("合法文件：六个字段都读到，规则源按前缀分桶", async () => {
    const { rules, dispose } = await loadRules(
      [
        "access = [\"rw /cache\", 'r- /ro', '-- **/*.pem']",
        'runnerCommand = ["/usr/bin/bwrap"]',
        'runnerFailureSignatures = ["bwrap: "]',
        "probeTimeoutMs = 1234",
        'cwd = "/work"',
        "diffBasisMaxBytes = 2048",
      ].join("\n"),
    );
    try {
      expect(rules.settings()).toMatchObject({
        runnerCommand: ["/usr/bin/bwrap"],
        runnerFailureSignatures: ["bwrap: "],
        probeTimeoutMs: 1234,
        cwd: "/work",
        diffBasisMaxBytes: 2048,
      });
      expect(rules.source()).toEqual({
        allowWrite: ["/cache"],
        readOnly: ["/ro"],
        deny: ["**/*.pem"],
      });
    } finally {
      await dispose();
    }
  });

  test("文件缺失：全用默认值，规则为空（不阻断启动）", async () => {
    const { rules, dispose } = await loadRules(undefined);
    try {
      expect(rules.settings()).toMatchObject({
        access: [],
        runnerCommand: [],
        runnerFailureSignatures: [],
        probeTimeoutMs: 5_000,
        diffBasisMaxBytes: 10 * 1024 * 1024,
      });
      expect(rules.source()).toEqual({ allowWrite: [], readOnly: [], deny: [] });
    } finally {
      await dispose();
    }
  });

  test("坏文件（不是 TOML）：退到没有规则，仍起得来", async () => {
    const { rules, dispose } = await loadRules("access = [");
    try {
      expect(rules.source()).toEqual({ allowWrite: [], readOnly: [], deny: [] });
      expect(rules.settings().probeTimeoutMs).toBe(5_000);
    } finally {
      await dispose();
    }
  });

  test("字段不认识：整份退到没有规则（挑一半字段生效比一条都不生效更难查）", async () => {
    const { rules, dispose } = await loadRules(
      ['access = ["-- *.pem"]', 'unknownField = "ignored"', "diffBasisMaxBytes = 4096"].join("\n"),
    );
    try {
      expect(rules.source()).toEqual({ allowWrite: [], readOnly: [], deny: [] });
      expect(rules.settings().diffBasisMaxBytes).toBe(10 * 1024 * 1024);
    } finally {
      await dispose();
    }
  });

  test("字段类型不对：退到没有规则（半套配置比没有更危险）", async () => {
    const { rules, dispose } = await loadRules(
      ['access = ["-- *.pem"]', 'probeTimeoutMs = "not a number"'].join("\n"),
    );
    try {
      expect(rules.source()).toEqual({ allowWrite: [], readOnly: [], deny: [] });
    } finally {
      await dispose();
    }
  });

  test("条目语法不对：同样退到没有规则", async () => {
    const { rules, dispose } = await loadRules('access = ["x /cache"]');
    try {
      expect(rules.source()).toEqual({ allowWrite: [], readOnly: [], deny: [] });
    } finally {
      await dispose();
    }
  });

  // 用户自己写的模板缺变量时**按前缀分档**（语义在 `src/rules.ts` 的 `ruleSourceOf`）：
  // `rw` / `r-` 是「用户想要的能力」→ 跳过该条并点名，其余规则照旧生效；
  // `--` 是「用户写下的边界」→ 整份退化（跳过它等于静默放宽沙箱，那是安全洞）。
  // 默认文件按本机路径生成（`defaults.ts`），所以这两条只咬用户手写的模板。
  test("rw / r- 条目里的变量未设：跳过该条并点名变量与条目，其余规则照旧生效", async () => {
    const { rules, warns, dispose } = await loadRules(
      ['access = ["rw /cache", "r- {{ env.DSH_SANDBOX_TEST_UNSET }}", "-- **/*.pem"]'].join("\n"),
    );
    try {
      expect(rules.source()).toEqual({
        allowWrite: ["/cache"],
        readOnly: [],
        deny: ["**/*.pem"],
      });
      expect(warns).toHaveLength(1);
      expect(warns[0]).toContain("skips the access entry");
      expect(warns[0]).toContain('"r- {{ env.DSH_SANDBOX_TEST_UNSET }}"');
      expect(warns[0]).toContain("DSH_SANDBOX_TEST_UNSET");
      // 不是退化：不该出现「没有规则生效」那句（那会让读日志的人以为整份都没了）。
      expect(warns[0]).not.toContain("no sandbox rules are applied");
    } finally {
      await dispose();
    }
  });

  test("-- 条目里的变量未设：整份退到没有规则，恰好一条 warn（不许静默丢拒绝项）", async () => {
    // 混着写：`rw` 那条本该被跳过，但同一份文件里有一条 `--` 失败就是整份失效——
    // 日志里只该留「整份失效」那一条，不能先报一句「跳过了 rw 那条」。
    const { rules, warns, dispose } = await loadRules(
      [
        'access = ["rw {{ env.DSH_SANDBOX_TEST_UNSET }}", "-- {{ env.DSH_SANDBOX_TEST_UNSET }}"]',
      ].join("\n"),
    );
    try {
      expect(rules.source()).toEqual({ allowWrite: [], readOnly: [], deny: [] });
      expect(warns).toHaveLength(1);
      expect(warns[0]).toContain("unusable access entry");
      expect(warns[0]).toContain("DSH_SANDBOX_TEST_UNSET");
      expect(warns[0]).toContain("no sandbox rules are applied");
    } finally {
      await dispose();
    }
  });
});
