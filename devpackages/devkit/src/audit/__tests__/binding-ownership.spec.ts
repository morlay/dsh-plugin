// 判据：@RemoteGroup 的绑定字段只在 src/endpoint/ 的**契约**上声明（binding-ownership.ts）。
//
// 咬的错误：绑定写到宿主实现类或适配行上——入口服务读的是契约那一份，适配行的实例根本不进 store，
// 所以那是「写了却没人读」的静默失效。
//
// 正反两向都钉：契约上→绿；住 src/server/ / src/ 顶层→红；无绑定的 @RemoteGroup({ name })→绿。
// 另有两条守边界：判据自检（契约上一个绑定都没有就成了瞎判据）、多字段/换行写法照样认。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { findBindingOwnershipViolations } from "../binding-ownership.ts";

/**
 * 一个带绑定的 @RemoteGroup。
 * @param name - 组名。
 * @param member - 绑定字段名。
 * @returns 源码。
 */
function withBinding(name: string, member: string): string {
  return [
    "export class ProbeEndpoint {",
    "  @RemoteMethod() ping(): void {}",
    "}",
    '@RemoteGroup({ name: "' + name + '", ' + member + ": async () => ({ descriptors: [] }) })",
    "export class ProbeEndpointDefault extends ProbeEndpoint {}",
  ].join("\n");
}

describe("绑定只在 src/endpoint/ 的契约上声明", () => {
  test("绑定在 src/endpoint/ → 绿，且计入自检", async () => {
    const report = await findBindingOwnershipViolations([
      {
        file: "packages/agent/dsh-probe/src/endpoint/probe.endpoint.ts",
        source: withBinding("probe", "loadTypertRemote"),
      },
    ]);
    expect(report.violations).toEqual([]);
    expect(report.contractBindings, "契约上真的数到了").toBe(1);
  });

  test("绑定在 src/server/ → 红，并指出该住哪", async () => {
    const report = await findBindingOwnershipViolations([
      {
        file: "packages/agent/dsh-probe/src/server/probe.endpoint.ts",
        source: withBinding("probe", "loadTypertRemote"),
      },
    ]);
    expect(report.violations).toEqual([
      { file: "packages/agent/dsh-probe/src/server/probe.endpoint.ts", member: "loadTypertRemote" },
    ]);
  });

  test("绑定在 src/ 顶层（适配行/宿主 service 的位置）→ 也红", async () => {
    const report = await findBindingOwnershipViolations([
      {
        file: "packages/agent/dsh-probe/src/probe.service.ts",
        source: withBinding("probe", "TypertRemote"),
      },
    ]);
    expect(report.violations).toEqual([
      { file: "packages/agent/dsh-probe/src/probe.service.ts", member: "TypertRemote" },
    ]);
  });

  test("没有绑定的 @RemoteGroup({ name }) → 绿（普通契约与裸宿主行都在这档）", async () => {
    const plain = [
      '@RemoteGroup({ name: "probe" })',
      "export class ProbeEndpoint {}",
      "@RemoteGroup()",
      "export class ProbeEndpointDefault extends ProbeEndpoint {}",
    ].join("\n");
    const report = await findBindingOwnershipViolations([
      { file: "packages/agent/dsh-probe/src/server/probe.endpoint.ts", source: plain },
    ]);
    expect(report).toEqual({ contractBindings: 0, violations: [] });
  });

  test("多字段 / 换行写的装饰器照样认（AST 解析，不是字面正则）", async () => {
    const multiline = [
      "@RemoteGroup({",
      '  name: "probe",',
      "  loadTypertRemote: async () => ({ descriptors: [] }),",
      "})",
      "export class ProbeEndpointDefault {}",
    ].join("\n");
    const report = await findBindingOwnershipViolations([
      { file: "packages/agent/dsh-probe/src/server/probe.endpoint.ts", source: multiline },
    ]);
    expect(report.violations.map((v) => v.member), "换行写也要抓到").toEqual(["loadTypertRemote"]);
  });
});
