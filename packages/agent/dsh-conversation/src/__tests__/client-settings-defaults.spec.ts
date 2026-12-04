// 两条**展示默认值**的落点判据：`ui-chat.transcriptView` 与 `ui-settings-general.welcomeNoticeVersion`
// 必须由**宿主侧**的装配层（`SettingSchema` 的 base）给，不能靠用户在 `settings.toml` 里手写一条。
//
// 为什么判据在这里而不是浏览器侧：上游两条 client 行的 `apply` 只吃 `ctx`
// （`ui-chat/src/client/apply.ts:90`、`ui-settings-general/src/client/index.ts:85`），
// `fromCordis` 的 `mount(ctx, config, deps)` 第二参传进去没人接；上游唯一的注入口是它自己读的
// `ctx.configForms.get('<ns>')`，那份值来自宿主的 `settings/describe`（schema 默认 ⊕ base ⊕ 用户层）。
// 所以「默认值生效」这件事只能在这一层验：空 dataDir（用户什么都没写）+ 单项装配。
//
// 反向验证：`boot(false)` 不装那一行 —— 两个命名空间直接不在 `describe` 里，上下游行的默认值接管
// （`detailed` / 未确认）。把实现摘掉，本文件的正面用例必红。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { WELCOME_NOTICE_VERSION } from "@deepseek-ai/dsh-client-ui-settings-models/src/onboarding-copy.ts";
import { bootstrapApplication, type App } from "@morlay/zephyr";
import { AppEnv, RemoteHandlers, RemoteHandlersDefault, provideRemoteGroups } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { provideSetting } from "@morlay/dsh-setting/server";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { ClientRowSettingsDefaults } from "../server/client-settings-defaults.service.ts";
import { arrayFieldOf, isRecord, recordFieldOf, stringFieldOf } from "./support/wire.ts";

/** `settings/describe` 的一个命名空间视图（只声明本文件读的字段）。 */
interface DescribeView {
  readonly ns: string;
  /** 生效值：schema 默认 ⊕ base ⊕ 用户层。 */
  readonly value?: Record<string, unknown> | undefined;
  /** 装配层（行 config）：没有这个字段表示这一层不存在。 */
  readonly base?: Record<string, unknown> | undefined;
  /** 用户层：用户没写过就没有这个键。 */
  readonly user?: unknown;
}

/**
 * 起一棵「设置机制 + 被测行」的树。数据根是空 tmpdir：用户层没有、`settings.toml` 不存在。
 * @param withDefaults - 装不装被测行（`false` 就是反向验证：把实现摘回去）。
 * @returns 起好的应用。
 */
async function boot(withDefaults: boolean): Promise<App> {
  const root = await mkdtemp(join(tmpdir(), "dsh-client-settings-defaults-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const app = await bootstrapApplication({
    providers: [
      { provide: AppEnv, useValue: createTestingAppEnv({ root }) },
      // 设置机制（schema 注册表 + 文档 + `settings/*` 端点）：本行的落点就是注册表。
      ...provideSetting(),
      ...(withDefaults ? [ClientRowSettingsDefaults] : []),
      RemoteHandlersDefault,
      ...provideRemoteGroups(),
    ],
    timeoutMs: 20_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

/**
 * 取 `settings/describe` 里某个命名空间的视图。
 * @param app - 起好的应用。
 * @param ns - 命名空间。
 * @returns 视图；没有就是 `undefined`。
 */
async function viewOf(app: App, ns: string): Promise<DescribeView | undefined> {
  const described: unknown = await app.get(RemoteHandlers).invoke("settings/describe", {});
  const views = arrayFieldOf(described, "namespaces");
  if (views === undefined) return undefined;
  for (const view of views) {
    const found = describeViewOf(view);
    if (found?.ns === ns) return found;
  }
  return undefined;
}

/**
 * 把 `describe` 里的一项收成 {@link DescribeView}（只读本文件用到的字段）。
 * @param value - `namespaces` 里的一项。
 * @returns 视图；没有 `ns` 时 `undefined`。
 */
function describeViewOf(value: unknown): DescribeView | undefined {
  const ns = stringFieldOf(value, "ns");
  if (ns === undefined) return undefined;
  return {
    ns,
    value: recordFieldOf(value, "value"),
    base: recordFieldOf(value, "base"),
    user: isRecord(value) && Object.hasOwn(value, "user") ? Reflect.get(value, "user") : undefined,
  };
}

describe("上游 client 行的展示默认值由宿主侧给", () => {
  test("`ui-chat.transcriptView` 是 `verbose`（用户什么都没写）", { timeout: 20_000 }, async () => {
    const app = await boot(true);
    const view = await viewOf(app, "ui-chat");
    if (view === undefined) throw new Error("settings/describe 里没有 ui-chat 的视图");
    // 生效值：浏览器侧的 `TranscriptViewPolicy.adopt()` 读的就是它（`transcript-view.ts:72-75`）。
    expect(view.value?.transcriptView).toBe("verbose");
    // 来源必须是**装配层**，不是用户层：用户没写过，文档里不能有副本（那是本次要拆掉的错位）。
    expect(view.base?.transcriptView).toBe("verbose");
    expect(view.user).toBeUndefined();
  });

  test(
    "`ui-settings-general.welcomeNoticeVersion` 等于上游常量（值不手写）",
    { timeout: 20_000 },
    async () => {
      const app = await boot(true);
      const view = await viewOf(app, "ui-settings-general");
      if (view === undefined)
        throw new Error("settings/describe 里没有 ui-settings-general 的视图");
      // 钉的是**上游常量**而不是某个字符串：上游 bump 版本号时这条用例跟着走，而不是红。
      // `welcome-store.ts:108` 用精确相等判「用户确认过当前文案」，所以取值必须与之同源。
      expect(view.value?.welcomeNoticeVersion).toBe(WELCOME_NOTICE_VERSION);
      expect(view.base?.welcomeNoticeVersion).toBe(WELCOME_NOTICE_VERSION);
      expect(view.user).toBeUndefined();
    },
  );

  test(
    "反向：不装这一行 ⇒ 两个命名空间都不在 describe 里（值只来自这一行）",
    { timeout: 20_000 },
    async () => {
      const app = await boot(false);
      // 没有视图 ⇒ 浏览器侧 `configForms.get(...)` 是 `unavailable`，`TranscriptViewPolicy` 用上游默认
      // （`detailed`），`WelcomeNoticeStore` 停在未确认。这正是没有本行时的行为。
      expect(await viewOf(app, "ui-chat")).toBeUndefined();
      expect(await viewOf(app, "ui-settings-general")).toBeUndefined();
    },
  );
});
