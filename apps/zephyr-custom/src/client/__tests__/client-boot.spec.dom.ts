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
import { bootstrapApplication, Debugger as DebuggerToken, type App } from "@morlay/zephyr";
import { SidebarRightTabs } from "@morlay/zephyr-app/client";
import { appClientProviders } from "../client.provide.ts";

/**
 * 装一次真机清单，跑完所有 `onInit`，然后卸载。
 * @param label - 第几次（诊断用）。
 * @returns 装配后的行数与服务名（供断言用）。
 */
async function bootOnce(
  label: string,
): Promise<{ readonly rows: number; readonly failed: string[] }> {
  let app: App | undefined;
  try {
    app = await bootstrapApplication({ providers: appClientProviders(), timeoutMs: 120_000 });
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
  await app.dispose();
  return { rows: snapshot.rows.length, failed };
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
});
