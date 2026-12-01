// 判据：这份**宿主**清单单独 boot 时，缺的只许是「上游 profile 行会提供」的那些服务（`inject` 里列的名字）。
//
// 真机形态：dsh 形态里 `SessionScope` / `ToolGuidance` / per-agent 行都注入 `ToolRegistrations`
// （我们自己的契约，派生名 `zephyr-tool-registrations`）。zephyr 形态由 `provideAgent()` 带上实现，
// dsh 形态没人装——真机报的就是 `没有提供者：zephyr-tool-registrations（SessionScopeDefault 需要它）`。
// 所以缺口的判据是「名字在 `inject` 里」：不在就是这一层少装了一行，宿主也不会替我们装。
//
// `mountBundleAlone` 每轮只报**第一个**缺提供者的消费者类，拆掉它之后它剩下的依赖就再也不出现，
// 所以缺口清单是**下界**；上界由 `inject` 给（多等一个没人给的名字 = fiber 永远 PENDING，比报错更难查）。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { mountBundleAlone } from "@morlay/zephyr-app/testing";
import { inject, providers } from "../dsh-bundle.ts";

describe("session-mode 的宿主清单", () => {
  test("单独 boot 时缺的只有上游 profile 行提供的服务", async () => {
    const report = await mountBundleAlone(providers());
    expect(report.stoppedBy, "装配停在了一条不是「缺提供者」的错上").toBeUndefined();
    expect(
      report.gaps.map((gap) => gap.name).filter((name) => !inject.includes(name)),
      "这些名字既没有本地行提供、也不在 inject 里：dsh 形态启动即报「没有提供者」",
    ).toEqual([]);
  });
});
