// 「外观行点了没反应」的回归判据：`AppearanceRow` 的 `setTheme` 被调用后，**preference 变了、写请求也发了**。
//
// 这里的装配是真的：真 `SettingModule`（宿主端点 + 文档落盘）← 真 `RemoteDefault`（wire 面）
// ← `mockTransport`（唯一的替身：mock server）← 真 `SettingsHost`（上游 `ui-settings` 的 `ConfigForms`）
// ← 上游 `ui-theme` 的 `apply`（真 `ThemeRuntime` + 真 `AppearanceRow` 的注入面）。
//
// 只伪造 cordis 的上下文与 slot 登记表（`ctx.effect/on/emit/provide/inject` 与 `slots.inject/register`）：
// 它们不是被测面，被测面是「行的 `setTheme` → 运行时 → `ConfigForms` → wire → 宿主文档」。
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { THEME_SETTINGS_NAMESPACE } from "@deepseek-ai/dsh-client-ui-theme/src/theme-settings.ts";
import { provideAgent } from "@morlay/dsh-agent";
import { provideSession, provideSessionProjection } from "@morlay/dsh-session/server";
import { bootstrapApplication, type App } from "@morlay/zephyr";
import { Context as CordisContext } from "@deepseek-ai/cordis/src/context.ts";
import { AppEnv, UiThemeSchema } from "@morlay/zephyr-app";
import { RemoteHandlers, RemoteHandlersDefault, provideRemoteGroups } from "@morlay/zephyr-app";
import {
  ConfigForms,
  ClientConnection,
  Remote,
  mockTransport,
  provideRemoteTransport,
} from "@morlay/zephyr-app/client";
// `RemoteDefault` 只有模块入口导出（`@morlay/zephyr-app/client` 的 barrel 不带实现类）。
import { RemoteDefault } from "@morlay/zephyr-app/client";
import { describe, expect, test } from "@morlay/dsh-conversation/testing";
import { onTestFinished } from "vitest";
import { Setting } from "@morlay/dsh-setting";
import { provideSetting } from "@morlay/dsh-setting/server";
import { SettingsHost } from "../settings-host.ts";
import { TYPERT_REMOTE as SETTINGS_REMOTE } from "@deepseek-ai/dsh-api-settings-controller/remote";
import { apply as themeApply } from "@deepseek-ai/dsh-client-ui-theme/client";
import { isRecord, recordFieldOf } from "../../__tests__/support/wire.ts";

/** 只给数据根的运行环境（配置文档落在 `<dataDir>/settings.toml`）。 */
/**
 * 传输接缝的最小连接面：本 spec 的 wire 走 `mockTransport`，连接只用来满足 `RemoteDefault` 的注入
 * （真实现要浏览器 WebSocket）。
 */
class FakeConnection extends ClientConnection {
  readonly interactions = "none" as const;

  readonly generation = {
    getSnapshot: () => ({ id: 1, host: { home: "" } }),
    subscribe: () => () => {},
  };

  readonly isLoopback = true;

  readonly state = { getSnapshot: () => "connected" as const, subscribe: () => () => {} };

  readonly openWebSocket = (): WebSocket => {
    throw new Error("本 spec 用 mockTransport，不建真 socket");
  };

  readonly registerGenerationSource = () => () => {};

  readonly rpc = { call: async () => ({ ok: true as const, value: undefined }) };

  reconnect(): void {}

  readonly start = () => ({ stop: () => {} });
}

/** 一条发出的 wire 调用（打点来自 mock transport）。 */
interface WireCall {
  readonly endpoint: string;
  readonly payload: unknown;
}

/**
 * 装整套：宿主（真 `provideSetting` + 真端点）+ 客户端（真 `Remote` 走 mock transport + 真 `SettingsHost`）。
 *
 * `UiThemeSchema` 必须在清单里：`ui-theme` 这个命名空间的 schema 由它的拥有者注册，设置服务面才可能把
 * `value` 算成「schema 默认 ⊕ 用户层」。少了它，宿主会给出**只有用户层**的值（旧文档里只有 `preference`
 * 时三个字体字段就是 `undefined`），而消费方 `ThemeRuntime.adopt` 读的正是这份值。
 * @param existing - 已有的数据根（旧文档场景先往 `<root>/settings.toml` 写一份再起）；省略就新建。
 * @returns app、数据根、wire 记录（可按端点等）、以及取 `configForms` 的入口。
 */
async function boot(
  existing?: string,
): Promise<{ app: App; root: string; wire: WireCall[]; configForms: ConfigForms }> {
  const root = existing ?? (await mkdtemp(join(tmpdir(), "dsh-theme-row-")));
  if (existing === undefined) onTestFinished(() => rm(root, { recursive: true, force: true }));
  const app = await bootstrapApplication({
    providers: [
      ...provideSession(),
      ...provideSessionProjection(),

      { provide: AppEnv, useValue: createTestingAppEnv({ root: root }) },
      // `settings/describe` 的枚举源头是 provider 目录：真 `Llm` + 两条 provider 行。
      ...provideAgent(),
      ...provideSetting(),
      // `ui-theme` 的 schema 拥有者（装配层 `apps/zephyr-custom` 装的也是这一行）。
      UiThemeSchema,
      { provide: ClientConnection, useFactory: () => new FakeConnection() },
      RemoteHandlersDefault,
      ...provideRemoteGroups(),
      RemoteDefault,
      // `RemoteDefault` 直接入清单（没走 `provideClientRemote()`），传输行要单独给。
      ...provideRemoteTransport(),
      SettingsHost,
    ],
    timeoutMs: 20_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  const handlers = app.get(RemoteHandlers);
  // 按**实现类**取：`app.get` 认令牌，`RemoteDefault` 与 `Remote` 是同一个令牌，拿到的是同一份实例。
  const remote = app.get(RemoteDefault);
  const wire: WireCall[] = [];
  // mock server = 真宿主端点：客户端发出的每一帧都打点，再原样打回宿主。
  remote.useTransport(
    mockTransport({
      "settings/describe": (payload) => {
        wire.push({ endpoint: "settings/describe", payload });
        return handlers.invoke("settings/describe", {});
      },
      "settings/mutate": (payload) => {
        wire.push({ endpoint: "settings/mutate", payload });
        const args = recordFieldOf(payload, "args") ?? {};
        return handlers.invoke("settings/mutate", { ns: args.ns, ops: args.ops });
      },
    }),
  );
  await remote.$mount(SETTINGS_REMOTE);
  const configForms = app.get(ConfigForms);
  // **等一次成功的 `settings/describe` 读**：`SettingsHost` 在自己的 `onInit` 里就 `$mount` 了远端，而本 spec 的
  // mock transport 是之后才换上的，构造期那一次读因此落在真 fetch 上（`fetch failed`）。mirror 只在首次
  // `get()` / `ensure()` 时读，等一次才让每个用例都从「文档已在手」开始。
  await configForms.describe().ensure();
  return { app, root, wire, configForms };
}

/** 一行（`AppearanceRow` 的 slot 登记）：上游 `slots.register` 的载荷。 */
interface RowEntry {
  readonly store: { create(): { actions: unknown } };
  readonly inject: (actions: unknown) => {
    setTheme(id: string): void;
    setFontSize(role: string, px: number): void;
  };
}

/** 主题运行时里本 spec 读的那一面（`ThemeRuntime.getTheme`）。 */
interface ThemeRuntimeFace {
  getTheme(): {
    readonly preference: string;
    readonly fontFamilies: Readonly<Record<"text" | "code" | "terminal", string>>;
  };
}

/**
 * 判一个值是不是主题运行时（`apply` 把它 `provide` 成 `theme`）。
 * @param value - `ctx.get('theme')` 的返回值。
 * @returns 是不是主题运行时。
 */
function isThemeRuntime(value: unknown): value is ThemeRuntimeFace {
  return isRecord(value) && typeof Reflect.get(value, "getTheme") === "function";
}

/**
 * 上游 `ui-theme` 的 `apply` 要的 cordis 面：**真 cordis 根**，只把三个替身服务 `provide` 上去。
 *
 * 为什么不再手抄 ctx：`ctx` 是上游那一整张面（`effect` / `on` / `emit` / `provide` / `inject`），
 * 手抄一半就得靠断言把它冒充成 cordis `Context`——那正是「装配没接上」被藏起来的地方。
 * @param configForms - 真 `SettingsHost` 提供的 `ConfigForms`。
 * @returns 真 ctx、登记的 slot 行。
 */
function themeContextOf(configForms: ConfigForms): { ctx: CordisContext; rows: RowEntry[] } {
  const rows: RowEntry[] = [];
  const ctx = new CordisContext();
  ctx.provide("configForms", configForms);
  // `locale.register` 只在 apply 期被调一次；行文案不在被测面。
  ctx.provide("locale", { register: () => () => {}, bind: () => (key: string) => key });
  // slot 登记：上游 `inject(scope, factory)` 的语义是「scope 出现后再注册」，这里直接登记。
  ctx.provide("slots", {
    inject: (_scope: string, factory: () => unknown) => {
      factory();
      return () => {};
    },
    register: (entry: RowEntry) => {
      rows.push(entry);
      return () => {};
    },
    // `ui-theme` 在 apply 期把主题 hook 作为 root 标准源发出去（alpha.3 起）——本 spec 不读它。
    provideRoot: (_contribution: unknown) => () => {},
  });
  return { ctx, rows };
}

describe("外观行的写路径", () => {
  test(
    "行上的 `setTheme` 一调用：preference 变、发出 `settings/mutate`、宿主文档落值",
    {
      timeout: 20_000,
    },
    async () => {
      const { app, wire, configForms } = await boot();
      // `SettingsHost` 在 `onInit` 里 `$mount` 过一遍；mock transport 换掉后由测试重新 mount。
      await app.get(Remote).$mount(SETTINGS_REMOTE);

      const { ctx, rows } = themeContextOf(configForms);
      // 动态调：上游 `apply` 的入参是**插件增强过的** cordis `Context`（`ctx.configForms` 这些由装了它的人
      // 合并声明），而单元测试里那颗 ctx 是可构造的那份底座 —— 两者类型上不同，运行期是同一张面。
      // 这里按 `Function` 调一次（不声明它是什么），装配对不对由下面的断言判断。
      Reflect.apply(themeApply, undefined, [ctx]);
      const appearance = rows[0];
      if (appearance === undefined) throw new Error("ui-theme 没有登记外观行");

      // 行拿到的注入面（上游 `injected(actions)`）：这就是按钮 `onClick` 调的 `setTheme`。
      const face = appearance.inject(appearance.store.create().actions);
      face.setTheme("light");

      // ① 运行时状态：`ThemeRuntime.setTheme` 同步改 preference 并 publish。
      const runtime = ctx.get("theme");
      if (!isThemeRuntime(runtime)) throw new Error("apply 没有 provide 出 `theme` 运行时");
      expect(runtime.getTheme().preference).toBe("light");

      // ② 写请求：客户端真的发了 `settings/mutate`（wire 面），且 ops 指向 ui-theme 的 preference。
      // 写是异步的（`ThemeRuntime.write` 不阻塞事件处理），所以等它上 wire。
      await expect.poll(() => wire.length, { timeout: 5_000 }).toBeGreaterThan(0);
      const mutate = wire.find((call) => call.endpoint === "settings/mutate");
      expect(mutate?.payload).toMatchObject({
        args: {
          ns: THEME_SETTINGS_NAMESPACE,
          ops: [{ op: "set", path: ["preference"], value: "light" }],
        },
      });

      // ③ 落值：宿主的配置文档里存的是 light（「刷新读回」的前一半）。
      await expect
        .poll(() => app.get(Setting).snapshot()[THEME_SETTINGS_NAMESPACE], { timeout: 5_000 })
        .toEqual({ preference: "light" });
    },
  );
});

// 「改了、写通了、刷新就没了」的另一半：读的那一侧**从来不该缺字段**。
//
// 旧文档（`settings.toml` 里只有用户改过的那一个字段）或首启时，`ui-theme` 的 `value` 必须由**设置服务面**
// 按 schema 默认值补齐（`viewOf` 的 `effectiveValueOf(defaultsOf, base, user)`）；补在消费方（给
// `normalizeFontFamily` 收 `undefined`）是补错了地方——那条路要等别人来兜，兜不住的就是一条无人接的
// rejection（`ThemeRuntime.write` 的 `void operation().finally(...)`）。
describe("旧文档 / 首启的字体字段", () => {
  test(
    "旧文档只有 `preference` 时三项字体是空串（schema 默认），写完也不在 `adopt()` 里抛",
    { timeout: 20_000 },
    async () => {
      const root = await mkdtemp(join(tmpdir(), "dsh-theme-old-doc-"));
      onTestFinished(() => rm(root, { recursive: true, force: true }));
      // 手写 / 旧版本的文档：三个字体字段根本没有。
      await writeFile(join(root, "settings.toml"), '[ui-theme]\npreference = "dark"\n', "utf8");

      const { app, configForms } = await boot(root);
      await app.get(Remote).$mount(SETTINGS_REMOTE);
      const { ctx, rows } = themeContextOf(configForms);
      Reflect.apply(themeApply, undefined, [ctx]);
      const runtime = ctx.get("theme");
      if (!isThemeRuntime(runtime)) throw new Error("apply 没有 provide 出 `theme` 运行时");

      // ① 采纳：读得回旧文档里的 preference（值不完整时 `adopt()` 在 `durableFontFamilies` 就抛了）。
      await expect.poll(() => runtime.getTheme().preference, { timeout: 5_000 }).toBe("dark");
      // ② 字体三项是 `''`（= 用内置字体栈），不是 `undefined`。
      expect(runtime.getTheme().fontFamilies).toEqual({ text: "", code: "", terminal: "" });

      // ③ 写一次：`write()` 在 finally 里再 `adopt()` 一遍 —— 原崩溃点就在这条异步路径上。
      const appearance = rows[0];
      if (appearance === undefined) throw new Error("ui-theme 没有登记外观行");
      appearance.inject(appearance.store.create().actions).setTheme("light");
      await expect.poll(() => runtime.getTheme().preference, { timeout: 5_000 }).toBe("light");
      await expect
        .poll(() => app.get(Setting).snapshot()[THEME_SETTINGS_NAMESPACE], { timeout: 5_000 })
        .toEqual({ preference: "light" });
    },
  );
});
