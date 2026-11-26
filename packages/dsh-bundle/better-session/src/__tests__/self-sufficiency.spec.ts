// 判据：**发布线装的这一份**单独 boot 时，缺口只许落在「宿主会提供」的能力上。
//
// 与 `dsh-bundle/session-mode` 的同名判据同族；用 `clientProviders()` 保证「测试 = 发布线」。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { mountBundleAlone } from "@morlay/zephyr-app/testing";
import { clientProviders } from "../dsh-bundle.client.ts";

/**
 * 宿主（dsh web shell）提供、且与我们的面**等价**的能力。
 *
 * 这是**合同**，不是白名单：每收进一个名字都要能指出「等价」的证据。收不进来的名字就是缺口。
 */
const HOST_PROVIDED = [
  // 传输的载体（`ClientConnection`）**我们自己带**（`clientProviders()` 里有 `provideClientConnection()`）。
  // 定名表 client 侧 `Slots` 的 alias 判同义（上游 `ui-renderer` 的 `registry.ts:184`）。
  "slots",
  // `SessionController`（alias `sessionController`）与 `UiWorkspace`（alias `uiWorkspace`）：
  // 会话目录与工作区选择是**宿主域**的行，bundle 只消费（定名表 client 侧 `uiWorkspace` 同义）。
  "session-controller",
  "uiWorkspace",
];

describe("better-session 的 client 清单", () => {
  test("单独 boot 时只缺宿主提供的那几个能力", async () => {
    const report = await mountBundleAlone(clientProviders());
    expect(report.stoppedBy).toBeUndefined();
    expect(report.gaps.map((gap) => gap.name).sort()).toEqual([...HOST_PROVIDED].sort());
  });
});
