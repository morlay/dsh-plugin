// 读装配清单条目的两个口：条目是「实现类 / 带 `provide` 的条目」的联合（`ProviderEntry`），
// 直接读 `.provide` 在插件条目上会报错——所以按 `in` 收窄一次，两个 spec 共用这一份。
import type { ClassProvider, ProviderEntry } from "@morlay/zephyr";

/**
 * 清单条目 → 它声明的实现：裸实现类就是它自己，条目就是条目上的 `provide`（插件条目没有这个键）。
 * @param entry - 清单条目。
 * @returns 该条目装配的东西。
 */
export function providedOf(entry: ProviderEntry | undefined): unknown {
  if (entry === undefined) return undefined;
  if (typeof entry === "function") return entry;
  return "provide" in entry ? entry.provide : undefined;
}

/**
 * 条目是不是「用这个实现类装配」的那条：是的话它的 `config` 就按该类的配置类型读（不用再断言一次形状）。
 * @param entry - 清单条目。
 * @param provide - 实现类。
 * @returns 能不能按 `ClassProvider<P>` 读这条。
 */
export function isRowOf<P extends ClassProvider["provide"]>(
  entry: ProviderEntry,
  provide: P,
): entry is ClassProvider<P> {
  return "provide" in entry && entry.provide === provide;
}
