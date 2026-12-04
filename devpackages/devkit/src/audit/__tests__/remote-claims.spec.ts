// 端点认领差集的判据（`remote-claims.ts`）：解析、闭包、差集三个方向都要有判据。
//
// **反向那条是本文件存在的理由**：装配清单里缺一个 `provideXxx()`，或它被 `without(…)` 剔掉，
// 差集必须把那个组报出来——否则这条规则对「浏览器 404」没有任何价值。
import { describe, expect, test } from "vitest";
import {
  assemblyFactsOf,
  installedOf,
  missingClaimsOf,
  remoteFactsOf,
  buildUpstreamIndex,
  resolveUpstreamSpecifier,
  routeGroupOf,
  type ProvideList,
  type RemoteClaim,
  type RemoteDemand,
} from "../remote-claims.ts";

const CONTRACT = [
  '@Injectable({ name: "settings" })',
  '@RemoteGroup({ name: "settings" })',
  "export abstract class SettingsEndpoint {}",
].join("\n");

const HOST_ROW = [
  "@RemoteGroup()",
  "@Injectable()",
  "export class SettingEndpointDefault extends SettingsEndpoint implements OnInit {",
  "  private readonly handlers = inject(RemoteHandlers);",
  "  onInit(): void { registerRemoteGroup(this.handlers, this); }",
  "}",
  "export const provideSetting = provide([SettingLoader, SettingEndpointDefault]);",
].join("\n");

const ROUTE_ROW = [
  "@Injectable()",
  "export class OpenInAppHostRow extends fromCordis(OpenInAppHost, Plugin) {",
  "  onInit(): void {",
  '    this.webServer.register({ kind: "exact", path: "/open-in-app/apps", handler });',
  '    this.connection.fetch.register({ path: "/api/present.host" });',
  "  }",
  "}",
  "export const provideOpenInApp = provide([OpenInAppHostRow]);",
].join("\n");

describe("routeGroupOf", () => {
  test("`/api/<名>` 取第二段，其余取首段", () => {
    expect(routeGroupOf("/api/present.host")).toBe("present.host");
    expect(routeGroupOf("/open-in-app/apps")).toBe("open-in-app");
    expect(routeGroupOf("/")).toBe("");
  });
});

describe("remoteFactsOf", () => {
  test("`@RemoteGroup()` 无名的行沿**跨文件**契约类解析组名", async () => {
    const shared = new Map<string, { group: string; base: string; own: boolean }>();
    const contract = await remoteFactsOf("pkg/src/endpoint/settings.endpoint.ts", CONTRACT, shared);
    const host = await remoteFactsOf(
      "pkg/src/server/settings.endpoint.ts",
      HOST_ROW,
      shared,
    );
    expect(contract.demands.map((demand) => demand.group)).toEqual(["settings"]);
    expect(host.claims).toEqual([
      {
        kind: "handler",
        group: "settings",
        row: "class:SettingEndpointDefault",
        file: "pkg/src/server/settings.endpoint.ts",
      },
    ]);
    expect(host.unknown).toEqual([]);
  });

  test("HTTP 路由行按路径前缀给出组名（两类载体都算）", async () => {
    const facts = await remoteFactsOf("pkg/src/server/open-in-app.service.ts", ROUTE_ROW);
    expect(facts.claims.map((claim) => [claim.kind, claim.group, claim.row])).toEqual([
      ["route", "open-in-app", "class:OpenInAppHostRow"],
      ["route", "present.host", "class:OpenInAppHostRow"],
    ]);
  });

  test("`provide([...])` 的清单与 `remoteDescriptor` 行都被记下来", async () => {
    const source = [
      "export const provideX = provide([",
      "  SomeRow,",
      '  remoteDescriptor(() => import("@deepseek-ai/dsh-x/remote")),',
      "]);",
    ].join("\n");
    const facts = await remoteFactsOf("pkg/src/server/x.provide.ts", source);
    expect(facts.lists).toEqual([
      { provide: "provideX", rows: ["class:SomeRow", "spec:@deepseek-ai/dsh-x/remote"] },
    ]);
    expect(facts.claims).toEqual([
      {
        kind: "descriptor",
        group: "",
        row: "spec:@deepseek-ai/dsh-x/remote",
        file: "pkg/src/server/x.provide.ts",
      },
    ]);
  });
});

describe("装配清单 → 装上的行", () => {
  const lists: readonly ProvideList[] = [
    { provide: "provideSetting", rows: ["class:SettingEndpointDefault"] },
    { provide: "provideOpenInApp", rows: ["class:OpenInAppHostRow"] },
  ];
  const claims: readonly RemoteClaim[] = [
    { kind: "handler", group: "settings", row: "class:SettingEndpointDefault", file: "a" },
    { kind: "route", group: "open-in-app", row: "class:OpenInAppHostRow", file: "b" },
  ];
  const demands: readonly RemoteDemand[] = [
    { group: "settings", file: "endpoint/settings.endpoint.ts" },
    { group: "open-in-app", file: "ui/open-in-app.client.ts" },
  ];
  const groupsOf = (): readonly string[] => [];

  test("清单点名了两份 provide：两个组都算装上", async () => {
    const assembly = await assemblyFactsOf(
      [
        "function deploymentProviders() { return [...provideSetting(), ...provideOpenInApp()]; }",
        "return [...deploymentProviders()];",
      ].join("\n"),
    );
    const installed = installedOf({
      calls: assembly.calls,
      edges: assembly.edges,
      lists,
      removals: [],
      withouts: assembly.withouts,
    });
    expect([...installed.rows].sort()).toEqual([
      "class:OpenInAppHostRow",
      "class:SettingEndpointDefault",
    ]);
    expect(
      missingClaimsOf({
        demands,
        claims,
        installedRows: installed.rows,
        upstreamGroupsOf: groupsOf,
      }).missing,
    ).toEqual([]);
  });

  test("**清单缺 `provideSetting()` → 差集报 `settings`**（这条是规则的唯一价值证明）", async () => {
    const assembly = await assemblyFactsOf(
      [
        "function deploymentProviders() { return [...provideOpenInApp()]; }",
        "return [...deploymentProviders()];",
      ].join("\n"),
    );
    const installed = installedOf({
      calls: assembly.calls,
      edges: assembly.edges,
      lists,
      removals: [],
      withouts: assembly.withouts,
    });
    const { missing } = missingClaimsOf({
      demands,
      claims,
      installedRows: installed.rows,
      upstreamGroupsOf: groupsOf,
    });
    expect(missing).toEqual([
      { group: "settings", demands: ["endpoint/settings.endpoint.ts"], claimedSomewhere: true },
    ]);
  });

  test("`without(SettingEndpointDefault)` 剔掉的行不算装上，差集要说是「有行但没装」", async () => {
    const assembly = await assemblyFactsOf(
      [
        "function deploymentProviders() { return [...provideSetting(without(SettingEndpointDefault)), ...provideOpenInApp()]; }",
        "return [...deploymentProviders()];",
      ].join("\n"),
    );
    const installed = installedOf({
      calls: assembly.calls,
      edges: assembly.edges,
      lists,
      removals: [],
      withouts: assembly.withouts,
    });
    const { missing } = missingClaimsOf({
      demands,
      claims,
      installedRows: installed.rows,
      upstreamGroupsOf: groupsOf,
    });
    expect(missing.map((item) => [item.group, item.claimedSomewhere])).toEqual([
      ["settings", true],
    ]);
  });

  // **没有豁免清单**：差集里的每一项都必须有认领；「不是 unary remote」这类组要在抽取口径里就不算需求。
  test("挂载上游类的行算认领：组名从上游包声明的 namespace 解析", async () => {
    const { missing, unknown } = missingClaimsOf({
      demands: [{ group: "spec:@deepseek-ai/dsh-x/remote", file: "src/ui/x.ts" }],
      claims: [
        {
          kind: "mount",
          group: "spec:@deepseek-ai/dsh-x",
          row: "class:Row",
          file: "src/server/row.ts",
        },
      ],
      installedRows: new Set(["class:Row"]),
      upstreamGroupsOf: (specifier) =>
        specifier === "@deepseek-ai/dsh-x" || specifier === "@deepseek-ai/dsh-x/remote"
          ? ["x"]
          : [],
    });
    expect(unknown).toEqual([]);
    expect(missing).toEqual([]);
  });
});

describe("装载入口统一注册（`entryService` 认领）", () => {
  // 宿主行是裸 `@RemoteGroup()`、自己不调 `registerRemoteGroup`（注册在入口服务内部）。
  const HOST_WITHOUT_SELF_REGISTER = [
    "@RemoteGroup()",
    "export class SettingEndpointDefault extends SettingsEndpoint {}",
    "export const provideSetting = provide([SettingEndpointDefault]);",
  ].join("\n");

  /**
   * 起一份「契约 + 宿主行 + 装配清单」的事实，返回差集。
   * @param withEntry - 清单里装不装 `provideRemoteGroups()`。
   * @returns 差集。
   */
  async function diffWith(withEntry: boolean) {
    const shared = new Map<string, { group: string; base: string; own: boolean }>();
    await remoteFactsOf("pkg/src/endpoint/settings.endpoint.ts", CONTRACT, shared);
    // 宿主行也要过一遍解析（填类表），否则 `entryService` 认领在真实链路里没有依据。
    await remoteFactsOf("pkg/src/server/settings.endpoint.ts", HOST_WITHOUT_SELF_REGISTER, shared);
    const lists: readonly ProvideList[] = [
      { provide: "provideSetting", rows: ["class:SettingEndpointDefault"] },
    ];
    // 装配清单：入口服务**装或不装**是唯一变量。
    const assembly = await assemblyFactsOf(
      withEntry
        ? "return [...provideSetting(), ...provideRemoteGroups()];"
        : "return [...provideSetting()];",
    );
    const installed = installedOf({
      calls: assembly.calls,
      edges: assembly.edges,
      lists,
      removals: [],
      withouts: assembly.withouts,
    });
    const demands: readonly RemoteDemand[] = [{ group: "settings", file: "endpoint/settings.endpoint.ts" }];
    // 入口服务装了才补 `entryService` 认领（汇总器的口径，见 `summarize.ts`）。
    const entryInstalled = installed.provides.has("provideRemoteGroups");
    const claims: readonly RemoteClaim[] = entryInstalled
      ? [{ kind: "entryService", group: "settings", row: "class:SettingEndpointDefault", file: "" }]
      : [];
    return missingClaimsOf({
      demands,
      claims,
      installedRows: installed.rows,
      upstreamGroupsOf: () => [],
    }).missing;
  }

  test("清单装了入口服务：宿主行不必自己注册，组也算有认领", async () => {
    // 前提：这一行**自己**没有 `registerRemoteGroup(…, this)`，静态认领只剩入口那一条。
    const host = await remoteFactsOf("pkg/src/server/x.ts", HOST_WITHOUT_SELF_REGISTER);
    expect(host.claims.filter((claim) => claim.kind === "handler")).toEqual([]);
    expect(await diffWith(true)).toEqual([]);
  });

  test("清单**不装**入口服务：同一个组必须变回「没有认领者」（判据有牙的唯一证据）", async () => {
    expect(await diffWith(false)).toEqual([
      { group: "settings", demands: ["endpoint/settings.endpoint.ts"], claimedSomewhere: false },
    ]);
  });

  test("统一入口的 `registerRemoteGroup(handlers, instance)` 不算 handler 认领（它替别人注册）", async () => {
    const facts = await remoteFactsOf(
      "pkg/src/api-remotes/remote-groups.service.ts",
      [
        "export class RemoteGroupsDefault {",
        "  onInit(): void {",
        "    this.disposers.push(registerRemoteGroup(handlers, instance));",
        "  }",
    ].join("\n"),
    );
    // 第二实参不是 `this` ⇒ 不是自注册：入口服务自己不该变成一条组认领行
    // （那样会得到「认领行的组名解析不出」这条噪声）。
    expect(facts.claims).toEqual([]);
  });

  test("自注册那一形态仍然算 handler 认领（老写法不退化）", async () => {
    const facts = await remoteFactsOf(
      "pkg/src/server/x.endpoint.ts",
      [
        '@RemoteGroup({ name: "x" })',
        'export class XEndpointDefault extends XEndpoint {',
        '  onInit(): void { registerRemoteGroup(this.handlers, this); }',
        "}",
      ].join("\n"),
    );
    expect(facts.claims).toEqual([
      { kind: "handler", group: "x", row: "class:XEndpointDefault", file: "pkg/src/server/x.endpoint.ts" },
    ]);
  });

  test("`extends fromCordis(契约, 上游类)` 的基类取第一个实参（不是空串）", async () => {
    const facts = await remoteFactsOf(
      "pkg/src/server/y.endpoint.ts",
      [
        "export class YRow extends fromCordis(YEndpoint, Upstream) {}",
        "export class ZRow extends ZBase {}",
      ].join("\n"),
    );
    const byName = new Map(facts.classes.map((fact) => [fact.name, fact]));
    expect(byName.get("YRow")?.base, "fromCordis 的第一个实参就是契约").toBe("YEndpoint");
    expect(byName.get("ZRow")?.base, "普通 extends 照旧").toBe("ZBase");
  });
});

describe("认领追到上游产物（跨包转出链）", () => {
  /** 真实链的三跳（同包相对 → 跨包 → 上游），与 `remote-upstream-chain.spec.ts` 的事实同一份。 */
  const CHAIN_INDEX = buildUpstreamIndex({
    entries: [
      { pkg: "@morlay/dsh-conversation", subpath: "./server", file: "src/server/index.ts" },
      { pkg: "@morlay/dsh-session", subpath: "./endpoint", file: "src/endpoint/index.ts" },
    ],
    reexports: [
      {
        pkg: "@morlay/dsh-conversation",
        file: "src/server/session-controller.remote.ts",
        exported: "SESSION_CONTROLLER_REMOTE",
        local: "SESSION_CONTROLLER_REMOTE",
        spec: "@morlay/dsh-session/endpoint",
      },
      {
        pkg: "@morlay/dsh-session",
        file: "src/endpoint/index.ts",
        exported: "SESSION_CONTROLLER_REMOTE",
        local: "SESSION_CONTROLLER_REMOTE",
        spec: "./session-controller.remote.ts",
      },
      {
        pkg: "@morlay/dsh-session",
        file: "src/endpoint/session-controller.remote.ts",
        exported: "SESSION_CONTROLLER_REMOTE",
        local: "TYPERT_REMOTE",
        spec: "@deepseek-ai/dsh-api-session-controller/remote",
      },
    ],
  });

  test("正向：`session` 的那个常量追到上游产物（链不断在中间那一跳）", () => {
    expect(
      resolveUpstreamSpecifier(
        {
          pkg: "@morlay/dsh-conversation",
          file: "src/server/session.endpoint.ts",
          local: "SESSION_CONTROLLER_REMOTE",
          specifier: "./session-controller.remote.ts",
        },
        CHAIN_INDEX,
      ),
    ).toBe("@deepseek-ai/dsh-api-session-controller/remote");
  });

  test("反向：去掉那条 `typert.remotes.register(...)` → 不再产生认领", async () => {
    const withClaim = await remoteFactsOf(
      "src/server/session.endpoint.ts",
      [
        "export class ApiSessionControllerHost extends fromCordis(A, B) {",
        "  onInit(): void { this.typert.remotes.register(SESSION_CONTROLLER_REMOTE); }",
        "}",
      ].join("\n"),
      new Map(),
      () => undefined,
      (local) =>
        local === "SESSION_CONTROLLER_REMOTE" ? "./session-controller.remote.ts" : undefined,
    );
    expect(withClaim.pendingMounts, "有那行才有一条待追").toHaveLength(1);

    const withoutClaim = await remoteFactsOf(
      "src/server/session.endpoint.ts",
      [
        "export class ApiSessionControllerHost extends fromCordis(A, B) {",
        "  onInit(): void {}",
        "}",
      ].join("\n"),
      new Map(),
      () => undefined,
      () => undefined,
    );
    expect(withoutClaim.pendingMounts, "去掉那行就没有认领").toEqual([]);
  });

  test("反向之二：实参指向**另一个**上游模块时，追到的说明符跟着变（不是硬编码）", () => {
    const index = buildUpstreamIndex({
      entries: [{ pkg: "@morlay/dsh-conversation", subpath: "./server", file: "src/server/index.ts" }],
      reexports: [
        {
          pkg: "@morlay/dsh-conversation",
          file: "src/server/other.remote.ts",
          exported: "OTHER_REMOTE",
          local: "TYPERT_REMOTE",
          spec: "@deepseek-ai/dsh-api-other-controller/remote",
        },
      ],
    });
    expect(
      resolveUpstreamSpecifier(
        {
          pkg: "@morlay/dsh-conversation",
          file: "src/server/session.endpoint.ts",
          local: "OTHER_REMOTE",
          specifier: "./other.remote.ts",
        },
        index,
      ),
    ).toBe("@deepseek-ai/dsh-api-other-controller/remote");
  });
});
