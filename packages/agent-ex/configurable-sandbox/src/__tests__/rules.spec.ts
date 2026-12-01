import { describe, expect, test } from "@morlay/zephyr/testing";
import { join } from "node:path";
import type { SandboxExecutionPolicy } from "@morlay/dsh-sandbox/contract";
import {
  blocksWrite,
  compileRules,
  expandEnvTemplates,
  globToRegexSource,
  isEmptyRules,
  isDenied,
  isReadOnly,
  parseAccess,
  ruleSourceOf,
  type SkippedAccessEntry,
  withoutAllowRoots,
  writableRootsWith,
} from "@morlay/configurable-sandbox";

const WORKSPACE = "/ws";

function denyRules(entries: string[], workspace = WORKSPACE) {
  return compileRules(
    ruleSourceOf(
      entries.map((entry) => `-- ${entry}`),
      {},
    ),
    workspace,
  );
}

function readOnlyRules(entries: string[], workspace = WORKSPACE) {
  return compileRules(
    ruleSourceOf(
      entries.map((entry) => `r- ${entry}`),
      {},
    ),
    workspace,
  );
}

describe("parseAccess", () => {
  test("解析数组形式（每项一条），前缀决定归属", () => {
    const parsed = parseAccess([
      "rw /cache",
      "r- /config",
      "-- mise.*.toml",
      "rw build",
      "r- {{ env.XDG_STATE_HOME }}",
      "-- **/*.pem",
    ]);
    expect(parsed.allowWrite).toEqual(["/cache", "build"]);
    expect(parsed.readOnly).toEqual(["/config", "{{ env.XDG_STATE_HOME }}"]);
    expect(parsed.deny).toEqual(["mise.*.toml", "**/*.pem"]);
  });

  test("解析多行文本形式（每行一条），空行与缩进忽略", () => {
    const parsed = parseAccess(
      ["  rw {{ env.XDG_CACHE_HOME }}", "", "  -- mise.*.toml", "-- **/*.pem", ""].join("\n"),
    );
    expect(parsed.allowWrite).toEqual(["{{ env.XDG_CACHE_HOME }}"]);
    expect(parsed.deny).toEqual(["mise.*.toml", "**/*.pem"]);
  });

  test("空配置与未配置等价", () => {
    expect(parseAccess(undefined)).toEqual({ allowWrite: [], readOnly: [], deny: [] });
    expect(parseAccess([])).toEqual({ allowWrite: [], readOnly: [], deny: [] });
    expect(parseAccess("\n\n")).toEqual({ allowWrite: [], readOnly: [], deny: [] });
  });

  test("缺前缀或前缀后没有路径时报错（规则不因写法歧义而变形）", () => {
    expect(() => parseAccess(["mise.*.toml"])).toThrow(/must start with "rw " .*or "-- "/);
    expect(() => parseAccess("rwfoo /cache")).toThrow(/must start with/);
    expect(() => parseAccess(["rw", "--"])).toThrow(/carries no path/);
  });
});

describe("expandEnvTemplates", () => {
  test("展开 {{ env.NAME }} 并保留其余文本", () => {
    expect(expandEnvTemplates("{{ env.XDG_CACHE_HOME }}/foo", { XDG_CACHE_HOME: "/cache" })).toBe(
      "/cache/foo",
    );
    expect(expandEnvTemplates("{{env.HOME}}", { HOME: "/home/u" })).toBe("/home/u");
    expect(expandEnvTemplates("/plain/path", {})).toBe("/plain/path");
  });

  test("引用未设置或为空的环境变量时抛错（规则不静默变形）", () => {
    expect(() => expandEnvTemplates("{{ env.MISSING }}", {})).toThrow(
      /unset environment variable "MISSING"/,
    );
    expect(() => expandEnvTemplates("{{ env.EMPTY }}", { EMPTY: "" })).toThrow(/unset/);
  });
});

describe("ruleSourceOf", () => {
  /** 收集被跳过的条目（生产里这条通道是 SandboxRulesDefault.skip 的 warn）。 */
  function skippedOf(): { skipped: SkippedAccessEntry[]; onSkip: (s: SkippedAccessEntry) => void } {
    const skipped: SkippedAccessEntry[] = [];
    return { skipped, onSkip: (entry) => skipped.push(entry) };
  }

  test("rw / r- 引用的变量未设置或为空：跳过该条，并点名变量与条目原文", () => {
    const { skipped, onSkip } = skippedOf();
    const source = ruleSourceOf(
      [
        "rw /cache",
        "rw {{ env.MISSING }}",
        "rw {{ env.EMPTY }}",
        "r- {{ env.CONFIG }}",
        "r- {{ env.MISSING }}",
        "-- **/*.pem",
      ],
      { EMPTY: "", CONFIG: "/config" },
      onSkip,
    );
    expect(source).toEqual({
      allowWrite: ["/cache"],
      readOnly: ["/config"],
      deny: ["**/*.pem"],
    });
    expect(skipped).toEqual([
      { entry: "rw {{ env.MISSING }}", variables: ["MISSING"] },
      { entry: "rw {{ env.EMPTY }}", variables: ["EMPTY"] },
      { entry: "r- {{ env.MISSING }}", variables: ["MISSING"] },
    ]);
  });

  test("一条条目引用多个变量时全点名（同一个变量出现多次只报一次）", () => {
    const { skipped, onSkip } = skippedOf();
    const source = ruleSourceOf(["rw {{ env.A }}/{{ env.B }}/{{ env.A }}"], {}, onSkip);
    expect(source.allowWrite).toEqual([]);
    expect(skipped).toEqual([
      { entry: "rw {{ env.A }}/{{ env.B }}/{{ env.A }}", variables: ["A", "B"] },
    ]);
  });

  test("-- 引用的变量未设置或为空仍然抛错（拒绝规则不许静默消失）", () => {
    const { skipped, onSkip } = skippedOf();
    expect(() => ruleSourceOf(["-- {{ env.MISSING }}"], {}, onSkip)).toThrow(
      /unset environment variable "MISSING"/,
    );
    expect(() => ruleSourceOf(["-- {{ env.EMPTY }}"], { EMPTY: "" }, onSkip)).toThrow(/unset/);
    // 同一份文件里混着 rw 与 -- 时也整份失败：抛错前先报「跳过」会让人以为剩下的规则还在。
    expect(() => ruleSourceOf(["rw {{ env.MISSING }}", "-- {{ env.GONE }}"], {}, onSkip)).toThrow(
      /GONE/,
    );
    expect(skipped).toEqual([]);
  });

  test("变量设了照常展开（跳过只发生在未设置或为空时）", () => {
    const { skipped, onSkip } = skippedOf();
    const source = ruleSourceOf(
      ["rw {{ env.CACHE }}", "r- {{ env.CONFIG }}", "-- {{ env.SECRETS }}"],
      { CACHE: "/cache", CONFIG: "/config", SECRETS: "**/*.pem" },
      onSkip,
    );
    expect(source).toEqual({
      allowWrite: ["/cache"],
      readOnly: ["/config"],
      deny: ["**/*.pem"],
    });
    expect(skipped).toEqual([]);
  });
});

describe("globToRegexSource", () => {
  test("* 不跨目录、** 跨目录、**/ 匹配零层", () => {
    const single = globToRegexSource("/ws/mise.*.toml");
    expect(new RegExp(`^${single}$`).test("/ws/mise.local.toml")).toBe(true);
    expect(new RegExp(`^${single}$`).test("/ws/sub/mise.local.toml")).toBe(false);
    // `*` 要吃掉一整个"点与点之间"的段：`mise.*.toml` 只覆盖**带中间段的变体**，不含 `mise.toml` 本身。
    // 这个边界是**有意**的用法（默认那份配置不敏感、要保护的正是环境特有的变体），不是漏写——策略文本里
    // 列的是规则原文，别把它读成"这条路径被拒"。要连 `mise.toml` 一起拒，得写 `mise*.toml` 或另加精确路径。
    expect(new RegExp(`^${single}$`).test("/ws/mise.toml")).toBe(false);

    const nested = globToRegexSource("/ws/**/*.pem");
    expect(new RegExp(`^${nested}$`).test("/ws/key.pem")).toBe(true);
    expect(new RegExp(`^${nested}$`).test("/ws/a/b/key.pem")).toBe(true);

    const deep = globToRegexSource("/ws/**");
    expect(new RegExp(`^${deep}$`).test("/ws/a/b")).toBe(true);
  });

  test("转义正则元字符、透传字符类（[!…] 按 glob 习惯取反）", () => {
    expect(new RegExp(`^${globToRegexSource("/ws/a.b")}$`).test("/ws/aXb")).toBe(false);
    expect(new RegExp(`^${globToRegexSource("/ws/a?c")}$`).test("/ws/abc")).toBe(true);
    expect(new RegExp(`^${globToRegexSource("/ws/[ab].txt")}$`).test("/ws/b.txt")).toBe(true);
    expect(new RegExp(`^${globToRegexSource("/ws/[!ab].txt")}$`).test("/ws/c.txt")).toBe(true);
    expect(new RegExp(`^${globToRegexSource("/ws/[!ab].txt")}$`).test("/ws/a.txt")).toBe(false);

    expect(globToRegexSource("/ws/**/*.pem")).not.toContain("(?:");
  });
});

describe("compileRules", () => {
  test("相对规则相对工作区绝对化，字面规则命中自身与后代", () => {
    const rules = denyRules(["mise.toml", "secrets"]);
    expect(rules.denySubtrees).toEqual([join(WORKSPACE, "mise.toml"), join(WORKSPACE, "secrets")]);
    expect(isDenied(rules, join(WORKSPACE, "mise.toml"))).toBe(true);
    expect(isDenied(rules, join(WORKSPACE, "secrets/deep/token"))).toBe(true);
    expect(isDenied(rules, join(WORKSPACE, "secretsx"))).toBe(false);
    expect(isDenied(rules, join(WORKSPACE, "readme.md"))).toBe(false);
  });

  test("glob 规则按模式匹配，绝对规则原样保留", () => {
    const rules = denyRules(["mise.*.toml", "/etc/ssl/**/*.pem"]);
    expect(rules.denySubtrees).toEqual([]);
    expect(isDenied(rules, join(WORKSPACE, "mise.local.toml"))).toBe(true);
    expect(isDenied(rules, join(WORKSPACE, "sub/mise.local.toml"))).toBe(false);
    expect(isDenied(rules, "/etc/ssl/private/key.pem")).toBe(true);
    expect(isDenied(rules, "/etc/ssl/readme.md")).toBe(false);
  });

  test("rw 条目支持模板与相对路径，但必须是具体路径", () => {
    const source = ruleSourceOf(["rw {{ env.CACHE }}", "rw build"], { CACHE: "/cache" });
    const rules = compileRules(source, WORKSPACE);
    expect(rules.allowRoots).toEqual(["/cache", join(WORKSPACE, "build")]);
    expect(() => compileRules(ruleSourceOf(["rw build/*"], {}), WORKSPACE)).toThrow(
      /must name a concrete path/,
    );
  });

  test("空规则与 withoutAllowRoots", () => {
    const empty = compileRules(ruleSourceOf(undefined, {}), WORKSPACE);
    expect(isEmptyRules(empty)).toBe(true);
    const rules = compileRules(ruleSourceOf(["rw /cache", "-- x"], {}), WORKSPACE);
    expect(isEmptyRules(rules)).toBe(false);
    expect(withoutAllowRoots(rules).allowRoots).toEqual([]);
    expect(isEmptyRules(withoutAllowRoots(rules))).toBe(false);
  });

  test("r- 条目允许读、拒绝写，且优先于可写根", () => {
    const rules = readOnlyRules(["config", "**/*.pem"]);
    const file = join(WORKSPACE, "config", "app.toml");
    expect(isReadOnly(rules, file)).toBe(true);
    expect(blocksWrite(rules, file)).toBe(true);
    expect(isDenied(rules, file)).toBe(false);
    expect(isReadOnly(rules, join(WORKSPACE, "a/key.pem"))).toBe(true);
    expect(isReadOnly(rules, join(WORKSPACE, "readme.md"))).toBe(false);
  });

  test("命中优先级：-- 拒绝覆盖 r-，r- 覆盖可写根", () => {
    const rules = compileRules(
      ruleSourceOf(["rw .", "r- guarded", "-- guarded/secret"], {}),
      WORKSPACE,
    );
    expect(blocksWrite(rules, join(WORKSPACE, "guarded", "note.md"))).toBe(true);
    expect(isDenied(rules, join(WORKSPACE, "guarded", "note.md"))).toBe(false);
    expect(isDenied(rules, join(WORKSPACE, "guarded", "secret"))).toBe(true);
    expect(isReadOnly(rules, join(WORKSPACE, "plain.md"))).toBe(false);
  });

  test("writableRootsWith 把 rw 条目计入可写根，read-only 不追加", () => {
    const rules = compileRules(ruleSourceOf(["rw /cache"], {}), WORKSPACE);
    const writable: SandboxExecutionPolicy = { mode: "workspace-write", workspaceRoot: WORKSPACE };
    expect(writableRootsWith(rules, writable)).toContain("/cache");
    const readOnly: SandboxExecutionPolicy = { mode: "read-only", workspaceRoot: WORKSPACE };
    expect(writableRootsWith(rules, readOnly)).toEqual([]);
  });
});
