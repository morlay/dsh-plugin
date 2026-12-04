// 判据：**应用侧的 client 清单一句话拼起来不撞名**。
//
// 为什么要有这条：`provide` 严格（同名再注册直接抛 `service "x" has been registered`），
// 而「链 + 块」的组合里，链会用 `without(...)` 剔掉先单独装过的行——**漏剔一个就抛**。
// 实际踩过：`provideClientRemote()` 变成「传输 + `Remote`」两行后，链里只剔了 `RemoteDefault`，
// 应用启动即抛 `service "remote-transport" has been registered`。
//
// 这条在**不 boot** 的前提下验（只算名字），所以它能在 node 里跑，也不依赖 DOM。
import { tokenMetaOf, type ProviderEntry } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { appClientProviders } from "../client.provide.ts";

/**
 * 一条清单条目的实现类（取不到就是 `undefined`）。
 *
 * 条目有两种写法：直接给类，或给 `{ provide: 类 }`（`configure` 之后的形态）。剩下的条目形态
 * （`useValue` / `useFactory` / 插件对象）的 `provide` 不是类，按「没有实现类」跳过。
 * @param entry - 清单条目。
 * @returns 实现类，或 `undefined`。
 */
function implOfEntry(entry: ProviderEntry): Function | undefined {
  const impl: unknown = typeof entry === "function" ? entry : "provide" in entry ? entry.provide : undefined;
  return typeof impl === "function" ? impl : undefined;
}

/**
 * 一条清单条目提供的服务名与实现类名（没有令牌元数据的条目跳过）。
 *
 * 多值令牌（`multi`）允许同名多行，不算重复。
 * @param entry - 清单条目。
 * @returns 服务名与实现类名，或 `undefined`。
 */
function registrationOfEntry(
  entry: ProviderEntry,
): { readonly name: string; readonly impl: string } | undefined {
  const impl = implOfEntry(entry);
  if (impl === undefined) return undefined;
  try {
    const meta = tokenMetaOf(impl);
    // 两种条目不参与「按名字注册」：多值令牌，与 `InjectionToken` 造的纯令牌（`value: true`）。
    // 后者是 `fromCordis(...)` 适配行——服务由上游插件按它自己的名字发布，装配器不 `provide`
    // （所以它们同名是合法的：本清单里有二十多条都叫 `upstream`）。
    return meta.multi || meta.value === true ? undefined : { name: meta.name, impl: impl.name };
  } catch {
    return undefined;
  }
}

describe("应用侧 client 清单", () => {
  test("整份清单里没有重复的服务名（`provide` 会在启动期抛）", () => {
    const seen = new Map<string, string[]>();
    for (const entry of appClientProviders()) {
      const registration = registrationOfEntry(entry);
      if (registration === undefined) continue;
      const { name, impl } = registration;
      seen.set(name, [...(seen.get(name) ?? []), impl]);
    }
    const duplicates = [...seen]
      .filter(([, impls]) => impls.length > 1)
      .map(([name, impls]) => `${name}（${impls.join(" + ")}）`);
    expect(duplicates, `重复注册：${duplicates.join(", ")}`).toEqual([]);
  });
});
