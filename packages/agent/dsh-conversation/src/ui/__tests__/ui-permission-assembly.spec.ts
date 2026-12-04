// `UiPermission` 的**装配闭环**：装上去之后，上游 client 行必须能读到
// `ctx.remote.permissionPresets`（它的 `PermissionCatalogDirectory` 构造里就调 `.catalog()`）。
//
// 实机上这条一直静默失败过：
//
//   ✗ ui-permission: Cannot read properties of undefined (reading 'catalog')
//
// 报错点漂到上游内部，看不出是"`$mount` 没注册"还是"`ctx.remote` 拿到的不是我们的实例"。
// 这条 spec 把它钉在装配面：只装 client 链（`provideLocalRemote` = 进程内传输），断言
// `UiPermission` 能装配、且 `remote.permissionPresets.catalog` 真的能调到（宿主侧给个最小实现）。
import { bootstrapApplication, inject, Injectable, type App } from "@morlay/zephyr";
import {
  ConfigForms,
  provideClientConnection,
  Locale,
  Remote,
  RemoteAccess,
  SettingsSchema,
  Shortcuts,
  provideRenderer,
} from "@morlay/zephyr-app/client";
import { Connection, RemoteHandlers, RemoteHandlersDefault, provideRemoteGroups } from "@morlay/zephyr-app";
import {
  bootTwoSided,
  clientWithTransport,
  FakeConnectionHost,
  provideLocalRemote,
} from "@morlay/zephyr-app/testing";
import { provideClientRemote } from "@morlay/zephyr-app/client";
import { CommandUi } from "@morlay/dsh-command/ui";
import { provideSessionsStore } from "@morlay/dsh-conversation/ui";
import { PermissionPresetsEndpointDefault } from "@morlay/dsh-permission/server";
import { Permission } from "@morlay/dsh-permission";
import { describe, expect, test } from "@morlay/dsh-conversation/testing";
import { providePermissionUi } from "../permission-ui.provide.ts";
import { hasNamespaceMembers, namespaceOf } from "../remote-namespace.ts";
import { arrayFieldOf, booleanFieldOf, recordFieldOf, stringFieldOf } from "../../__tests__/support/wire.ts";

/** `permissionPresets` namespace 面里本 spec 用到的方法。 */
interface PermissionPresetsFace {
  catalog(): Promise<unknown>;
}
import { emptyStream } from "@morlay/zephyr-app/testing";
import { PERMISSION_PRESETS_REMOTE } from "@morlay/dsh-permission/endpoint";

/**
 * 宿主侧的会话端点：本 spec 只看 `ui-permission` 的装配，目录里「没有会话」就够（空 `items`）。
 *
 * 走的是**真 wire**（`clientWithTransport` 的 `LocalRemote` 接到这张路由表上），不是替身；
 * 之前这里是一份 `FakeSessions extends SessionController`（106 行、伪造整个本域契约），
 * 于是 `SessionControllerDefault` 的语义一次都没跑过——见 `.agents/standards/how-to-verify.md`。
 */
@Injectable()
class HostSessionEndpoints {
  private readonly handlers = inject(RemoteHandlers);

  onInit(): void {
    this.handlers.register("session/list", async () => ({ items: [] }));
    // 投影与会话生命周期都会开这条流：宿主没推帧，按 `signal` 收尾即可。
    this.handlers.registerStream("session/control", (_args, signal) => emptyStream(signal));
  }
}

/**
 * 装 client 链 + 权限的浏览器半（宿主侧只给 `permissionPresets` 那条端点，够 `catalog` 用）。
 * 生命周期由 `bootTwoSided` 自己收（`onTestFinished`）。
 * @returns 前端 app（被测面）。
 */
async function boot(): Promise<App> {
  // 两套装配两个 ctx：host 只有「端点 + 路由表」，client 只有 UI 链，LocalRemote 是唯一的桥。
  const two = await bootTwoSided({
    createHost: () => [
      {
        provide: Permission,
        useFactory: () => ({
          catalog: () => ({
            options: [
              { value: "read-only", name: "read-only" },
              { value: "workspace-write", name: "workspace-write" },
              { value: "danger-full-access", name: "danger-full-access" },
            ],
            defaultOptions: [
              { value: "read-only", name: "read-only" },
              { value: "workspace-write", name: "workspace-write" },
              { value: "danger-full-access", name: "danger-full-access" },
            ],
            defaultPreset: "workspace-write",
          }),
        }),
      },
      RemoteHandlersDefault,
      PermissionPresetsEndpointDefault,
      ...provideRemoteGroups(),
      // 会话目录的宿主应答（空目录）：客户端的真 store 首拉走这条路。
      HostSessionEndpoints,
    ],
    createClient: (host) =>
      clientWithTransport(host, [
        ...provideRenderer(),
        // `ui-settings` 的 mirror：上游权限行装配期读 `describe()`（订阅 + ensure + 读视图）。
        {
          provide: ConfigForms,
          useFactory: () => ({
            describe: () => ({
              getSnapshot: () => ({ view: undefined }),
              subscribe: () => () => {},
              ensure: async () => {},
              acceptView: () => {},
            }),
            getSnapshot: () => ({}),
            subscribe: () => () => {},
          }),
        },
        ...provideClientConnection(),
        // 上游浏览器行按 `ctx.connection` 严格读：把浏览器面按那个名字发布。
        // 装了 upload 行：它构造期往**宿主**连接登记路由，所以宿主面也要有。
        { provide: Connection, useFactory: () => new FakeConnectionHost() },
        // 真会话目录（本域契约的真实现）：之前的 `FakeSessions` 把它的语义整个替掉了。
        ...provideSessionsStore(),
        // 命令 UI：本 spec 的判据是权限行自己的装配与两条 face，命令面板不在被测面内。
        // 这里给一个**真契约**的空面（不是 `undefined`：上游分支会读 `decorate` / `dismiss`）。
        {
          provide: CommandUi,
          useFactory: () => ({
            register: () => () => {},
            decorate: () => () => {},
            dismiss: () => {},
          }),
        },
        { provide: RemoteAccess, useFactory: () => ({ can: () => true }) },
        {
          provide: Locale,
          useFactory: () => ({
            register: () => () => {},
            subscribe: () => () => {},
            bind: () => (key: string) => key,
          }),
        },
        {
          provide: Shortcuts,
          useFactory: () => ({
            catalog: { getSnapshot: () => [], subscribe: () => () => {} },
            register: () => () => {},
          }),
        },
        {
          provide: SettingsSchema,
          useFactory: () => ({ schemas: new Map(), register: () => {} }),
        },
        // 被测面：权限的浏览器半。
        ...providePermissionUi(),
      ]),
  });
  // 诊断：host 装配里到底有没有路由表（拿不到说明装配把这一行跳过了）。
  if (two.host.tryGet(RemoteHandlers) === undefined) {
    throw new Error("host 装配缺少 RemoteHandlers：清单里没有 RemoteHandlersDefault 这一行");
  }
  if (two.client === undefined) throw new Error("client 没装上");
  return two.client;
}

describe("remote 的 $mount（ui-permission 的前提）", () => {
  test(
    "`$mount(PERMISSION_PRESETS_REMOTE)` 之后能读到 `remote.permissionPresets.catalog`",
    { timeout: 20_000 },
    async () => {
      const app = await bootstrapApplication({
        providers: [
          ...provideLocalRemote(() => Promise.reject(new Error("这条用例只验 $mount，不调端点"))),
          ...provideRenderer(),
          // `ui-settings` 的 mirror：上游权限行装配期读 `describe()`（订阅 + ensure + 读视图）。
          {
            provide: ConfigForms,
            useFactory: () => ({
              describe: () => ({
                getSnapshot: () => ({ view: undefined }),
                subscribe: () => () => {},
                ensure: async () => {},
                acceptView: () => {},
              }),
              getSnapshot: () => ({}),
              subscribe: () => () => {},
            }),
          },
          ...provideClientConnection(),
        ],
        timeoutMs: 20_000,
      });
      try {
        const remote = app.get(Remote);
        await remote.$mount(PERMISSION_PRESETS_REMOTE);
        const face = namespaceOf(remote, "permissionPresets");
        expect(face, "`$mount` 之后 remote.permissionPresets 必须存在").toBeDefined();
        expect(typeof face?.catalog, "`catalog` 必须是函数").toBe("function");
      } finally {
        await app.dispose();
      }
    },
  );
});

describe("remote 的 $mount（真 RemoteDefault）", () => {
  test(
    "换成生产用的 `RemoteDefault`，`$mount` 之后同样能读到这条 face",
    { timeout: 20_000 },
    async () => {
      const app = await bootstrapApplication({
        providers: [
          // 只装 Remote 的实现（`provideClientRemote()` 就是它那几行），不装 client chain：
          // 后者会拖 theme（构建期依赖，单测装不起来）。
          ...provideClientRemote(),
          ...provideClientConnection(),
        ],
        timeoutMs: 20_000,
      });
      try {
        const remote = app.get(Remote);
        await remote.$mount(PERMISSION_PRESETS_REMOTE);
        const face = namespaceOf(remote, "permissionPresets");
        expect(face, "`RemoteDefault.$mount` 之后必须有这条 face").toBeDefined();
        expect(typeof face?.catalog).toBe("function");
      } finally {
        await app.dispose();
      }
    },
  );
});

describe("UiPermission 的装配", () => {
  test(
    "装配成功能读到 `remote.permissionPresets.catalog`（上游 client 行构造期就调它）",
    { timeout: 20_000 },
    async () => {
      const app = await boot();
      // `$mount` 之后命名空间必须在：上游 `PermissionCatalogDirectory` 的构造里直接读它。
      const remote = app.get(Remote);
      expect(
        namespaceOf(remote, "permissionPresets"),
        "`$mount` 之后 remote.permissionPresets 必须存在",
      ).toBeDefined();
      const face = namespaceOf(remote, "permissionPresets");
      if (!hasNamespaceMembers<PermissionPresetsFace>(face, ["catalog"])) {
        throw new Error("remote.permissionPresets 面缺 `catalog`：`$mount` 没跑？");
      }
      const result: unknown = await face.catalog();
      expect(booleanFieldOf(result, "ok")).toBe(true);
      expect(
        (arrayFieldOf(recordFieldOf(result, "value"), "options") ?? []).map((option) =>
          stringFieldOf(option, "value"),
        ),
      ).toEqual([
        "read-only",
        "workspace-write",
        "danger-full-access",
      ]);
    },
  );

  test("两条 face 都跟着 `$mount` 就位（摊平后不能丢任何一条）", { timeout: 20_000 }, async () => {
    const app = await boot();
    const remote = app.get(Remote);
    // 装配没抛错本身也是一条判据：`fromCordis` 会逐条核对 `'remote.permissionPresets'` /
    // `'remote.settings'`，缺一个当场失败。
    expect(namespaceOf(remote, "permissionPresets")).toBeDefined();
    expect(namespaceOf(remote, "settings"), "`settings` 这组也要 `$mount` 过").toBeDefined();
  });
});
