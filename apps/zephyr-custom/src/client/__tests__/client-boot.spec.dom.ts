// 判据：**真机浏览器半清单装得起来**（`appClientProviders()` 被 boot 过）。
//
// 为什么必须有这条：装配层的清单判据里只有「清单不撞名」（`assembly-duplicates.spec.ts`，只算名字、不 boot）。
// 于是 task-25 那类**装配序**缺陷（依赖令牌没归一 → 消费者排到提供者之前 → `sidebarRightTabs 未初始化`）
// 在测试里全绿、上真机即崩 —— 因为从来没有一处真的把这份清单装起来过。
//
// 判的是什么、不判什么：
// - **判**：清单能装配、每一行的 `onInit` 都跑完（`rows` 全 `started`）、关键面在装配后可用、能干净卸载；
// - **不判**：渲染出什么（渲染归 `render.smoke.spec.dom.ts` 与各域组件 spec）、界面行为、真宿主往返。
//
// **boot 两次**是「干净卸载」的判据形态：`provide` 严格（同名再注册直接抛），第一次没撤销干净，
// 第二次装配就会撞名。所以第二次成功 = 第一次真的放掉了它注册的一切。
import { describe, expect, test } from "@morlay/zephyr/testing";
import {
  bootstrapApplication,
  Debugger as DebuggerToken,
  without,
  type App,
  type ProviderEntry,
  type ProviderFeature,
} from "@morlay/zephyr";
import { ConfigForms, SidebarRightTabs } from "@morlay/zephyr-app/client";
import { TimelineUi } from "@morlay/dsh-timeline/ui";
import { appClientProviders } from "../client.provide.ts";

/**
 * 一条清单条目提供的实现类名（没有可读名字的条目给空串）。
 * @param entry - 清单条目。
 * @returns 实现类名。
 */
function implNameOf(entry: ProviderEntry): string {
  if (typeof entry === "function") return entry.name;
  const impl = (entry as { readonly provide?: unknown }).provide;
  return typeof impl === "function" ? impl.name : "";
}

/**
 * 装一次真机清单，跑完所有 `onInit`，然后卸载。
 * @param label - 第几次（诊断用）。
 * @param feature - 叠在清单上的变换（反向判据用 `without(行)`）。
 * @returns 装配后的行数、失败行、右栏页签 kind、cordis 服务名与 `configForms` 的实现类名。
 */
async function bootOnce(
  label: string,
  feature?: ProviderFeature,
): Promise<{
  readonly rows: number;
  readonly failed: string[];
  readonly tabKinds: readonly string[];
  readonly names: readonly string[];
  readonly formsClass: string;
}> {
  const base = appClientProviders();
  const providers = feature === undefined ? base : feature.apply(base);
  let app: App | undefined;
  try {
    app = await bootstrapApplication({ providers, timeoutMs: 120_000 });
  } catch (error) {
    // 装配中途抛时行名不在 message 里（抛的是行自己的错误）：把「第几次」补进去，红的时候能定位。
    throw new Error(
      `${label} 次装配失败：${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    );
  }
  const snapshot = app.get(DebuggerToken).diagnostics();
  const failed = snapshot.rows
    .filter((row) => row.state === "failed")
    .map((row) => `${row.name}：${row.reason ?? "(无原因)"}`);
  // 关键面：这就是 task-25 的崩溃点 —— `sidebarRightTabs` 的行 `onInit` 没跑时 `face` 会抛。
  // 装配「成功」但这一句抛，说明 onInit 序列里还有靠后置状态侥幸活着的一行。
  expect(
    () => app.get(SidebarRightTabs).entries(),
    "sidebarRightTabs 面在装配后必须可用",
  ).not.toThrow();
  // 装配**结果**面：右栏页签 kind（timeline 出现在这里）、cordis 服务名、`configForms` 的实现类。
  const tabs = app.get(SidebarRightTabs).entries();
  const forms = app.get(ConfigForms);
  const formsClass = (Object.getPrototypeOf(forms) as { constructor: { name: string } }).constructor
    .name;
  await app.dispose();
  return {
    rows: snapshot.rows.length,
    failed,
    tabKinds: tabs.map((entry) => entry.kind),
    names: snapshot.names,
    formsClass,
  };
}

describe("真机浏览器半清单（appClientProviders）", () => {
  test("装得起来：所有行 onInit 跑完、关键面可用、能干净卸载", async () => {
    const first = await bootOnce("第 1");
    expect(first.failed, `装配失败的行：\n${first.failed.join("\n")}`).toEqual([]);
    // 清单有近百行：远小于它说明中间有行被跳过（`hosted` 命中 / 空条目），那不是「装全了」。
    expect(first.rows).toBeGreaterThan(50);
  }, 180_000);

  test("装第二次也成功：第一次 dispose 真的撤销了它注册的一切", async () => {
    const second = await bootOnce("第 2");
    expect(second.failed, `装配失败的行：\n${second.failed.join("\n")}`).toEqual([]);
  }, 180_000);

  // 上游实验包 timeline 的浏览器半：它注册一个右栏页签（kind `timeline`）。
  test("timeline 的浏览器半装上了：右栏页签里有 kind=timeline", async () => {
    const booted = await bootOnce("timeline");
    expect(booted.failed, `装配失败的行：\n${booted.failed.join("\n")}`).toEqual([]);
    expect(booted.tabKinds).toContain("timeline");
  }, 180_000);

  // 反向：行去掉 → 页签**消失**（不是「还在但没数据」），装配本身仍绿。
  test("反向：without(TimelineUi) → timeline 页签消失，装配仍绿", async () => {
    const booted = await bootOnce("无 timeline", without(TimelineUi));
    expect(booted.failed, `装配失败的行：\n${booted.failed.join("\n")}`).toEqual([]);
    expect(booted.tabKinds).not.toContain("timeline");
    expect(booted.rows).toBeGreaterThan(50);
  }, 180_000);

  // 判据：**不装插件市场页**（本部署故意没有），timeline 的 client 行照样激活。
  // 它同时钉住「上游 `dsh.client.inject` 是信息性的」（那是 preflight / HMR 用的包名边，不序列激活）——
  // 否则下一个人看到 timeline 的 inject 列表里写着 plugin-manager，又会去装一堆包。
  test("不装 ui-plugin-manager：清单零命中、服务零命中，timeline 页签照样在", async () => {
    const pluginManagerRows = appClientProviders()
      .map((entry) => implNameOf(entry))
      .filter((name) => /plugin.?manager/i.test(name));
    expect(pluginManagerRows, "清单里不该有插件市场页的行").toEqual([]);
    const booted = await bootOnce("无插件市场");
    expect(booted.names.filter((name) => /plugin.?manager/i.test(name))).toEqual([]);
    expect(booted.tabKinds).toContain("timeline");
  }, 180_000);

  // 判据：`configForms` 必须是上游真实现，不是我们的占位实现 —— 占位的 `get()` 会抛，
  // timeline 的 client 行第一步就死在它上面（而且症状离原因很远）。
  test("configForms 是上游真实现（不是占位 ConfigFormsDefault）", async () => {
    const booted = await bootOnce("configForms");
    expect(booted.formsClass).toBe("ConfigForms");
  }, 180_000);
});
