// 钉**投影口径**（不钉完整产物：那种快照上游一改就红一片，红了只能改快照）。
//
// 四件事各一个最小用例：
//   ① `abstract` 类 → 逐成员投影；
//   ② 具体类 → 单成员包装；
//   ③ `Context` 键 → 类名（缺省推导 + `contractNames` 覆盖）；
//   ④ lookup 参数 → `${key}Id`，`signal` 不进 `parameters`。
import { describe, expect, test } from "vitest";
import { contractClassOf, contractFileNameOf, renderContract } from "../render.ts";
import { remoteMethodsOf, wireNameOf } from "../endpoint.ts";
import { type Node, parseSync } from "../oxc.ts";

/**
 * 一段源码 → program 节点（用例里构造最小上游形状）。
 * @param source - 源码。
 * @returns program 节点。
 */
function parseProbe(source: string): Node {
  // oxlint-disable-next-line node/no-sync -- oxc-parser 只有同步入口（纯 CPU 解析，不碰 IO）
  return parseSync("probe.ts", source).program;
}
import type { UpstreamFacts } from "../facts.ts";

/** 一份最小事实（用例只关心形态，不关心上游包名）。 */
const facts: UpstreamFacts = {
  name: "@deepseek-ai/dsh-probe",
  dir: "packages/probe/probe",
  hasRemoteFace: false,
  contextServices: [],
  brandModulePath: null,
  brandCastFunctions: [],
};

describe("契约投影的两支（`contractShapes` 显式声明，不靠 AST 的 abstract 判）", () => {
  test("`project` → 逐成员投影，**不写覆盖守卫**（签名是推导的，守卫同义反复）", () => {
    const text = renderContract(
      facts,
      { key: "probe", typeName: "ProbeService", side: "host" },
      [
        { name: "sandboxMode", kind: "getter" },
        { name: "resolve", kind: "method" },
      ],
      { className: "Probe", shape: "project", wrappedField: "probeService" },
    );
    expect(text).toContain('@Injectable({ name: "probe" })');
    expect(text).toContain('abstract readonly sandboxMode: ProbeService["sandboxMode"];');
    // `method` kind 渲染成**带括号的方法**（语义是「它能被调用」）；只有 getter / property 才是只读字段。
    expect(text).toContain('abstract resolve(...args: Parameters<ProbeService["resolve"]>): ReturnType<ProbeService["resolve"]>;');
    // **不写守卫**：成员签名是从 `ProbeService["成员"]` 推导的，不是手抄的——
    // `AssertCoveredStrict<ProbeService, Probe>` 守的是「成员等于它自己的成员」，同义反复。
    expect(text).not.toContain("Covered");
  });

  test("`wrap` → 单成员包装，且**不写**覆盖守卫（成员对不上是必然的）", () => {
    const text = renderContract(
      facts,
      { key: "webTerminals", typeName: "ClientTerminals", side: "client" },
      // `wrap` 那一支的成员面即使传进来也不该被用上。
      [{ name: "view", kind: "method" }],
      { className: "WebTerminals", shape: "wrap", wrappedField: "terminals" },
    );
    expect(text).toContain("abstract readonly terminals: ClientTerminals;");
    expect(text).not.toContain("view");
    // 断言「没有守卫**声明**」——import 行里有 `AssertCoveredStrict` 这个名字，不能只查 `Covered`。
    expect(text).not.toContain("export type WebTerminalsCovered");
    // client 侧不写 `name`：客户端形态没有上游服务名要别名。
    expect(text).toContain("@Injectable()");
  });
});

describe("命名：`Context` 键 → 契约类名 / 文件名", () => {
  test("缺省是键的 PascalCase", () => {
    expect(contractClassOf("shell")).toBe("Shell");
    expect(contractClassOf("shellEnv")).toBe("ShellEnv");
    expect(contractClassOf("webTerminals")).toBe("WebTerminals");
  });

  test("文件名按**键**的 kebab（不是类型名），**两侧同一个后缀**", () => {
    expect(contractFileNameOf({ key: "shellEnv", typeName: "ShellEnvRegistry", side: "host" })).toBe(
      "shell-env.contract.ts",
    );
    // client 侧**不用** `.contract.client.ts`：`contract/` 里住的本来就是契约，
    // `@Injectable()`（无 name）已经表达了「这是客户端侧的令牌」。
    expect(contractFileNameOf({ key: "webTerminals", typeName: "ClientTerminals", side: "client" })).toBe(
      "web-terminals.contract.ts",
    );
  });
});

describe("wire 名与参数过滤", () => {
  test("lookup 参数 → `${key}Id`", () => {
    expect(wireNameOf("agent")).toBe("agentId");
    expect(wireNameOf("session")).toBe("sessionId");
    expect(wireNameOf("workspaceFileScope")).toBe("workspaceFileScopeId");
  });

  test("**`signal` 不进 `parameters`**（上游用它做取消通道，wire 上没有它的位置）", () => {
    // 直接钉 `remoteMethodsOf` 的过滤口径：从一段最小源码投影。
    const source = [
      "import { Remote } from '@x/cordis'",
      "class Probe {",
      "  @Remote",
      "  attach(agent: Agent, id: string, signal: AbortSignal): Promise<void> { throw new Error() }",
      "  @Remote",
      "  list(sessionId: string): readonly string[] { return [] }",
      "}",
    ].join(String.fromCharCode(10));
    const parsed = [{ path: "probe.ts", source, program: parseProbe(source) }];
    const methods = remoteMethodsOf(parsed, "Probe");
    expect(methods.map((method) => method.name)).toEqual(["attach", "list"]);
    // `signal` 被滤掉；`agent` 走 lookup 名。
    expect(methods[0]?.parameters).toEqual(["agentId", "id"]);
    expect(methods[1]?.parameters).toEqual(["sessionId"]);
  });

  test("普通参数原样保留", () => {
    expect(wireNameOf("id")).toBe("id");
    expect(wireNameOf("request")).toBe("request");
    expect(wireNameOf("title")).toBe("title");
  });
});