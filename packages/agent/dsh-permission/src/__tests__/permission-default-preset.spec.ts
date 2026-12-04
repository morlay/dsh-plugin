// 默认权限档位的**读法**：装配给的档位 → `permissionPresets/catalog` 的 `defaultPreset`；
// 设置里改写 → 落盘 → 下一次启动按落盘值建会话。
//
// 首次启动**不写盘**：装配值住在 `SettingSchema` 的 base 层（schema 默认 ⊕ base ⊕ 用户层里的第二层），
// 用户层只装用户改过的 diff。写盘会把「部署默认的快照」当用户意图存下来，于是删不掉、也钉死未来默认值。
//
// 全走真的 `RemoteHandlers.invoke`：目录读 `permissionPresets/catalog`，默认档位的写走设置域的
// `settings/mutate`（上游 client 行的设置行正是这条路径），落盘由真 `SettingLoader` 写到
// `<dataDir>/settings.toml`。
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { provideAgent } from "@morlay/dsh-agent";
import { providePermissionFor } from "@morlay/dsh-permission/server";
import { BashSandbox, SandboxDefault, SandboxPolicyDefault } from "@morlay/dsh-sandbox";
import { provideSession, provideSessionProjection } from "@morlay/dsh-session/server";
import { provideSetting } from "@morlay/dsh-setting/server";
import { provideSubprocess } from "@morlay/dsh-subprocess/server";
import { bootstrapApplication, type App } from "@morlay/zephyr";
import { AppEnv, RemoteHandlers, parseToml } from "@morlay/zephyr-app";
import { RemoteHandlersDefault, provideRemoteGroups } from "@morlay/zephyr-app";
import { LocalRemote } from "@morlay/zephyr-app/testing";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import type { PermissionMode } from "../permission-mode.ts";
import { PermissionPresetsEndpointClient } from "../ui/permission-presets.endpoint.client.ts";
import { at } from "./support/wire.ts";

/** 一次起栈的参数。 */
interface BootOptions {
  /** 装配给的默认档位（`providePermissionFor(mode)`）。 */
  readonly mode?: PermissionMode;
  /** 复用上一轮的数据根（模拟「刷新/重启」）；缺省新建临时目录。 */
  readonly root?: string;
  /** 装不装设置机制（`provideSetting()`）；不装时本域只吃装配值。 */
  readonly setting?: boolean;
}

/**
 * 起真权限栈：设置域用真模块（JSON 文档 + `settings/*`），权限域按给定档位装配。
 * @param options - 数据根、默认档位与是否装设置机制。
 * @returns 应用、handler 表与数据根。
 */
async function boot(
  options: BootOptions = {},
): Promise<{ app: App; handlers: RemoteHandlers; root: string }> {
  const root = options.root ?? (await mkdtemp(join(tmpdir(), "dsh-permission-default-")));
  if (options.root === undefined) onTestFinished(() => rm(root, { recursive: true, force: true }));
  const app = await bootstrapApplication({
    providers: [
      ...provideSession(),
      ...provideSessionProjection(),

      // 类令牌用 `useFactory` 给实例（`useValue` 只对 `InjectionToken` 生效）。
      { provide: AppEnv, useValue: createTestingAppEnv({ root: root }) },
      ...provideAgent(),
      // 顺序即装配顺序：`shell` / `bash` 的适配面要先就位，权限行构造期就读 `ctx.shell.sandboxMode`。
      ...provideSubprocess(),
      SandboxDefault,
      SandboxPolicyDefault,
      BashSandbox,
      // 顺序即装配顺序：权限行在 onInit 里注册 schema，`SettingSchema` 那一行必须先就位。
      ...(options.setting === false ? [] : provideSetting()),
      ...providePermissionFor(options.mode ?? "workspace-write"),
      RemoteHandlersDefault,
      ...provideRemoteGroups(),
      // 客户端半：目录走契约的客户端形态读（`client.catalog()`），不再拼 wire 名。
      LocalRemote,
    ],
    timeoutMs: 20_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return { app, handlers: app.get(RemoteHandlers), root };
}

/** `permissionPresets` 目录的 `defaultPreset`（契约客户端：`client.catalog()` 回**裸值**；失败是异常）。 */
async function catalogDefaultOf(app: App): Promise<unknown> {
  const catalog = await app.get(PermissionPresetsEndpointClient).catalog();
  return catalog.defaultPreset;
}

/** 数据根下 `settings.toml` 的原文；文件不存在时 `undefined`。 */
async function settingsDocumentOf(root: string): Promise<string | undefined> {
  return await readFile(join(root, "settings.toml"), "utf8").catch(() => undefined);
}

describe("默认权限档位", () => {
  test(
    "判据①：空数据根 + 装配值就是目录里的默认档位（不装设置机制也一样）",
    { timeout: 20_000 },
    async () => {
      const withSetting = await boot();
      expect(await catalogDefaultOf(withSetting.app)).toBe("workspace-write");
      await withSetting.app.dispose();

      const without = await boot({ setting: false });
      expect(await catalogDefaultOf(without.app)).toBe("workspace-write");
    },
  );

  test("判据②：首次启动不写盘——卸载后数据根下没有 settings.toml", { timeout: 20_000 }, async () => {
    const { app, root } = await boot();
    expect(await catalogDefaultOf(app)).toBe("workspace-write");

    // 卸载时 `SettingLoader` 等写盘队列清空：此前若有写，文件此刻已经在了。
    await app.dispose();
    expect(await settingsDocumentOf(root), "装配值不是用户改过的 diff，不该落盘").toBeUndefined();
  });

  test(
    "用户删掉文档里那条 ⇒ 下次启动回到装配值（删除动作真的生效）",
    { timeout: 30_000 },
    async () => {
      const first = await boot();
      await first.handlers.invoke("settings/mutate", {
        ns: "permission",
        ops: [{ op: "set", path: ["defaultPreset"], value: "danger-full-access" }],
      });
      await first.app.dispose();

      // 用户的动作：把文档里那一整段删掉（手改 `settings.toml`）。
      await writeFile(join(first.root, "settings.toml"), "\n", "utf8");

      const second = await boot({ root: first.root });
      expect(await catalogDefaultOf(second.app), "删掉之后按装配值走").toBe("workspace-write");
      // 关键：删掉的那条**不许被原地写回**。写回时文件里会重新出现 `permission`，用户看起来就是「删不掉」。
      await second.app.dispose();
      const document = parseToml((await settingsDocumentOf(second.root)) ?? "");
      expect(document, "用户删掉的东西不该自己长回来").not.toHaveProperty("permission");
    },
  );

  test(
    "判据③：装配层换默认档位之后，重读拿到新值（没有用户层副本压住）",
    { timeout: 30_000 },
    async () => {
      const first = await boot({ mode: "workspace-write" });
      await first.app.dispose();

      // 同一份数据根、装配层换档：用户没改过任何东西，就该跟着装配层走。
      const second = await boot({ root: first.root, mode: "read-only" });
      expect(await catalogDefaultOf(second.app)).toBe("read-only");
    },
  );

  test(
    "设置页仍列得出这一行：`describe` 里有 permission，值是装配档位（用户层为空）",
    { timeout: 20_000 },
    async () => {
      const { handlers } = await boot();

      // 裸值口径：`settings/describe` 直接回视图。双包时这里会是 `{ ok, value }`（`described.ok` 才存在）。
      // `invoke` 交回没有类型的值：按判据要的那几层路径读。
      const described: unknown = await handlers.invoke("settings/describe", {});
      expect(described).not.toHaveProperty("ok");
      const namespaces = at(described, "namespaces");
      expect(namespaces).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ns: "permission",
            value: expect.objectContaining({ defaultPreset: "workspace-write" }),
            base: expect.objectContaining({ defaultPreset: "workspace-write" }),
          }),
        ]),
      );
      const permission = Array.isArray(namespaces)
        ? namespaces.find((entry) => at(entry, "ns") === "permission")
        : undefined;
      expect(permission, "用户没写过，用户层就不存在").not.toHaveProperty("user");
    },
  );

  test(
    "用户改写默认档位后落盘（只有那一个叶子），下一次启动按新值建会话",
    { timeout: 30_000 },
    async () => {
      const first = await boot();
      const written: unknown = await first.handlers.invoke("settings/mutate", {
        ns: "permission",
        ops: [{ op: "set", path: ["defaultPreset"], value: "danger-full-access" }],
      });
      // 裸值口径：`settings/mutate` 直接回该命名空间的视图。双包时这里会是 `{ ok, value }`（`written.ok` 才存在）。
      expect(written).not.toHaveProperty("ok");
      expect(at(written, "ns")).toBe("permission");

      // 卸载时 `SettingLoader` 等写盘队列清空：此时文件里应已是新值。
      await first.app.dispose();
      const document = parseToml((await settingsDocumentOf(first.root)) ?? "") as {
        permission?: Record<string, unknown>;
      };
      // 落盘只有用户改过的那一个叶子：装配层的 `presets` 在 base 里，被求差减掉（否则那份表会压住未来的装配值）。
      expect(document.permission).toEqual({ defaultPreset: "danger-full-access" });

      const second = await boot({ root: first.root });
      expect(await catalogDefaultOf(second.app)).toBe("danger-full-access");
    },
  );
});