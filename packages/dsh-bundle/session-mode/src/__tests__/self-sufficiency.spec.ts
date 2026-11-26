// 判据：**发布线装的这一份**单独 boot 时，缺口只许落在「宿主会提供」的能力上。
//
// 为什么用 `clientProviders()`：测试与发布线必须是**同一个清单**（否则「测试过」不代表「发布线好」）。
// 我们自己的能力出现在缺口里 = 少装了，发布线里会被宿主同名服务静默顶替或直接装配失败。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { mountBundleAlone } from "@morlay/zephyr-app/testing";
import { clientProviders } from "../dsh-bundle.client.ts";

/**
 * 宿主（dsh web shell）提供、且与我们的面**等价**的能力。
 *
 * 这是**合同**，不是白名单：每收进一个名字都要能指出「等价」的证据（定名表那一行或上游源码位置）。
 * 收不进来的名字就是缺口 —— 判据红，不许因为「跑不起来」往里塞（白名单会腐烂，合同不会）。
 */
const HOST_PROVIDED = [
  // 传输的载体（`ClientConnection`）**我们自己带**（`clientProviders()` 里有 `provideClientConnection()`）：
  // 它要 `location`/mux 的构造面，宿主那条是上游自己的服务名，不是我们的令牌。
  // 定名表 client 侧 `Locale` 的 alias 判同义。
  "locale",
  // 上游右栏行 `ctx.reflect.provide('sidebarRightTabs', …)`；我们的契约面直接就是上游 `SidebarRightTabRegistry`。
  "sidebarRightTabs",
  // 定名表 client 侧 `Slots` 的 alias 判同义（上游 `ui-renderer` 的 `registry.ts:184`）。
  "slots",
];

describe("session-mode 的 client 清单", () => {
  test("单独 boot 时只缺宿主提供的那几个能力", async () => {
    const report = await mountBundleAlone(clientProviders());
    expect(report.stoppedBy).toBeUndefined();
    expect(report.gaps.map((gap) => gap.name).sort()).toEqual([...HOST_PROVIDED].sort());
  });
});
