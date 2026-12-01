// 装配排查**台账**：本进程里出现过 / 被声明过的位置 key。
//
// **不是上游投影**（框架层红线④）：上游 `SlotRegistry` 的服务面上没有这两个成员（`keys` 在
// `SlotRegistry.prototype` 上不存在，`specDynamic` 是内部方法）。这是我们额外要的能力，所以独立成一个
// `@Injectable`、由适配层桥接，**不带上游名**。
//
// ⚠️ **dsh 形态下本契约不存在**：`SlotsDefault` 才提供它（dsh 形态装的是上游 `SlotRegistry`）。
// 消费方一律 `inject.optional(SlotLedger)` 并自带 absent 分支——「拿不到」不是错误，是这种形态的常态。
import { Injectable } from "@morlay/zephyr";

/** 位置台账（诊断用；上游没有对应能力）。 */
@Injectable()
export abstract class SlotLedger {
  /**
   * 本进程里**出现过**的所有位置 key。
   *
   * 上游注册表只能按 key 查、不能枚举；装配排查（「某个面的座位到底挂在哪个位置、有没有挂上」）
   * 没有它就只能靠猜。它记的是「这个位置被谁碰过」，不是「现在有几个条目」——卸载不回收。
   * @returns 位置 key 的稳定有序列表。
   */
  abstract keys(): readonly string[];

  /**
   * 某个位置**是否被声明过**（占据者的 `register({ children })` 里写了它）。
   *
   * 与 {@link keys}、`Slots.snapshot()` 的区别：`keys()` 只记「被注册或查询碰过的 key」，
   * `snapshot()` 只列**有 occupant** 的位置——声明了但还没有条目的位置在两边都看不见，
   * 而装配排查最常问的正是这一句（「上游那段 `register` 到底跑了没」）。
   * @param name - 位置 key。
   * @returns 声明过为 `true`。
   */
  abstract declared(name: string): boolean;

  /**
   * 记一笔「这个位置经我们这层注册过」（装配点调，不是查询面）。
   *
   * 为什么要显式记而不是从上游读：上游 `SlotRegistry` **不能枚举已注册的 key**（它的台账是内部
   * `SlotCore` 的，服务面只有按键查）。所以「哪些位置被碰过」只能由**注册路径**自己记，
   * 而注册路径就是 L2（`applySlotDeclaration` / `SlotViewBase` / `SlotViews.install`）。
   *
   * 语义边界：**上游行自己 `register` 的不在台账里**（那一侧没有可拦截的接管层；`SlotScopes` 的台账由
   * `SlotsRegistry.installScope` 覆写收齐，不适用于这里）。
   * @param key - 位置 key。
   */
  abstract seen(key: string): void;
}
