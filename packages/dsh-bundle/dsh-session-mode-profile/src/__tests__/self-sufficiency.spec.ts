// 判据：**发布线装的这一份**单独 boot 时，缺口只许落在「上游 client 行会提供」的能力上；
// 而 `export const inject` 必须正好覆盖这些缺口——它决定 fiber 什么时候 apply。
//
// 为什么判据不是 `inject === 缺口`：`mountBundleAlone` 每轮只报**第一个**缺提供者的消费者类，
// 拆掉它之后它剩下的依赖就再也不出现，所以缺口清单是**下界**。上界由 `UPSTREAM_CLIENT_SERVICES` 给：
// 等的名字必须在「上游 client 行真能发布的服务」里，否则 fiber 永远 PENDING（比报错更难查）。
//
// 为什么用 `clientProviders()`：测试与发布线必须是**同一个清单**（否则「测试过」不代表「发布线好」）。
import { tokenMetaOf } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { mountBundleAlone } from "@morlay/zephyr-app/testing";
import { clientProviders, inject } from "../dsh-bundle.client.ts";

/**
 * 上游 client 行发布的服务名（`inject` 只许从这里取）。
 *
 * 每一条都带出处：没有出处的不许进——那会把「等一个没人给的名字」写成假绿。
 */
const UPSTREAM_CLIENT_SERVICES = [
  // `dsh-client-locale`：`ctx.provide("locale", locale)`（`client/locale/src/client/index.ts`）。
  "locale",
  // gateway 的 client 半：`super(ctx, "remote")`（`api/gateway/src/client/index.ts`）。
  "remote",
  // `ui-sidebar-right`：`ctx.reflect.provide("sidebarRightTabs", tabs)`（`client/index.ts`）。
  "sidebarRightTabs",
  // `ui-renderer` 的槽注册表：`super(ctx, "slots")`（`client/registry.ts`）。
  "slots",
];

/**
 * 本清单自己发布的服务名（按令牌元数据）。
 *
 * 这些**不能**进 `inject`：等自己发布的东西 = fiber 永远不激活（死锁，且没有任何报错）。
 * @param providers - `clientProviders()` 的返回值。
 * @returns 服务名集合。
 */
function selfProvidedNames(providers: readonly unknown[]): string[] {
  const names: string[] = [];
  for (const entry of providers) {
    const impl = typeof entry === "function" ? entry : provideOf(entry);
    if (typeof impl !== "function") continue;
    try {
      names.push(tokenMetaOf(impl).name);
    } catch {
      // 没有令牌元数据的条目（值 / 工厂条目）不产生服务名。
    }
  }
  return names;
}

/**
 * 一条清单条目上的实现类（类条目本身就是它；值 / 工厂条目在 `provide` 上）。
 * @param entry - `clientProviders()` 里的一条。
 * @returns 实现类，没有则 `undefined`。
 */
function provideOf(entry: unknown): unknown {
  if (typeof entry !== "object" || entry === null || !("provide" in entry)) return undefined;
  return entry.provide;
}

describe("session-mode 的 client 清单", () => {
  test("单独 boot 时只缺上游 client 行提供的那几个能力", async () => {
    const report = await mountBundleAlone(clientProviders());
    expect(report.stoppedBy).toBeUndefined();
    for (const gap of report.gaps) {
      expect(UPSTREAM_CLIENT_SERVICES, `缺口 ${gap.name} 不是上游 client 行发布的服务`).toContain(
        gap.name,
      );
    }
  });

  // 漏一个 -> 在宿主的上游行之前 apply，预检报「没有提供者」；这是用户报的故障形态。
  test("inject 覆盖单机 boot 报出的每一个缺口", async () => {
    const report = await mountBundleAlone(clientProviders());
    expect(report.gaps.map((gap) => gap.name).filter((name) => !inject.includes(name))).toEqual([]);
  });

  // 多一个等不到的名字 -> fiber 永远 PENDING（没有报错、功能静默缺失）。
  test("inject 只等上游 client 行发布的服务", () => {
    expect(inject.filter((name) => !UPSTREAM_CLIENT_SERVICES.includes(name))).toEqual([]);
  });

  // 三层：L1 宿主（上游行）→ 由 `inject` 声明；L2 bundle 自带（宿主没有）；L3 我们的 ui 半。
  // L2/L3 一旦装了 L1 里已有的行，就变成「声明等宿主、却还自己装」——重复注册，或被 `hosted()` 静默跳过
  // （跳过 = 采纳宿主那份，不报错）。那时正确动作是从 ui 半剔掉那一行（`without(…)`），
  // 而且剔掉之后 `inject` 里必须留着它的名字（否则你剔了却不等人给你）。这条判据管的就是「自装 ∩ 等 = ∅」。
  test("inject 与 L2/L3 自装的服务不相交", () => {
    const self = new Set(selfProvidedNames(clientProviders()));
    expect(inject.filter((name) => self.has(name))).toEqual([]);
  });
});
