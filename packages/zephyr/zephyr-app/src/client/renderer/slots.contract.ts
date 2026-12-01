// Slot 注册表契约：**上游 `SlotRegistry` 公开面的干净投影** —— 一条不缺、一条不多（框架层红线④）。
//
// 缺一条的后果不是编译错，是上游组件（`ui-session` / `ui-chat` / `ui-layout` 那一大批）在我们体系里
// 读到 `undefined` 时崩；多一条的后果是 dsh 形态下 `inject` 拿到上游实例、那个成员是 `undefined`，
// 而类型上看不出来。两个方向都由文件末尾的双向守卫钉住。
//
// 我们额外要的能力**不在本契约上**：`SlotLedger`（装配排查台账）与 `SlotScopes`（按 scope 读 / 订阅）
// 是独立 `@Injectable`，由适配层桥接（见各自契约）。
import type { SlotRegistry } from "@deepseek-ai/dsh-client-ui-renderer/client";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/contract";

type Key = Parameters<SlotRegistry["entries"]>[0];

/**
 * 作用域名是 **string**：框架不认识任何具体名字（`session` / `workspace` 都是业务概念）。
 * 名字与它的语义由安装方（业务行）定义，框架只承诺「装了就有、没装给 absent」。
 */
@Injectable({ name: "slots" })
export abstract class Slots {
  abstract entries(key: Key): ReturnType<SlotRegistry["entries"]>;

  abstract entriesOfSlot(key: Key): ReturnType<SlotRegistry["entriesOfSlot"]>;

  abstract inject(key: Key, callback: () => unknown): () => void;

  abstract install(renderer: Parameters<SlotRegistry["install"]>[0]): void;

  /**
   * 装 locale 面（应用一套字典，boot-once）。
   *
   * **返回 `void`**（与上游一致，`registry.ts:320`）：撤销挂在**调用方的 fiber** 上——cordis 的 traceable
   * 代理在方法调用时把 `this.ctx` 换成调用方的 use site，于是上游那句 `this.ctx.effect(...)` 落到的正是
   * 「装它的那一行」。「一行会卸载后重挂」的诉求由此天然满足，调用方不需要自己记撤销。
   * 「第二条 locale 行」仍然抛（同一时刻只装一套字典）。
   * @param face - locale 面。
   */
  abstract installLocale(face: Parameters<SlotRegistry["installLocale"]>[0]): void;

  /**
   * 装一个 scope adapter（boot-once；撤销归调用方 fiber，同 {@link installLocale}）。
   *
   * 要**读回**装过的 adapter 或订阅变化，走 `SlotScopes`（我们额外能力，dsh 形态下不存在）。
   * @param scope - 作用域名。
   * @param adapter - 该作用域绑定的适配面。
   */
  abstract installScope(
    scope: Parameters<SlotRegistry["installScope"]>[0],
    adapter: Parameters<SlotRegistry["installScope"]>[1],
  ): void;

  abstract provideRoot(contribution: Parameters<SlotRegistry["provideRoot"]>[0]): () => void;

  /**
   * 注册一个位置的组件：`name` 按 `SlotMap` 的 key 收窄（拼错的 key 编不过）。
   *
   * **组件参数用 `SlotComponent<never>`**：上游 `register` 的组件位是「按 key 推断 props」的重载（7 个类型参数），
   * 用 `Parameters<…>[1]` 取会退化成所有 key 的组件类型的**交集**，于是任何具体组件都不可赋值——那是坏 API。
   * 这里显式放宽到「任意组件」：key 由 `name` 校验，props 的逐 key 校验留给装配方自证（上游 renderer 运行时照旧）。
   * **装配器那种「key 只有运行时才知道」的注册也走这里**（没有独立的 `registerDynamic`：那是我们自己造的词，
   * 上游没有，dsh 形态下必崩）。调用点用 `as never` 收窄。
   */
  abstract readonly register: SlotRegistry["register"];

  abstract readonly registerFactory: SlotRegistry["registerFactory"];

  abstract renderSlot(key: Key, owner: unknown): ReturnType<SlotRegistry["renderSlot"]>;

  abstract snapshot(root?: string): ReturnType<SlotRegistry["snapshot"]>;

  /** 某个位置的单调版本号（`ui-settings-general` 用它判断分节列表变了没）。 */
  abstract getVersion(key: Key): number;

  abstract subscribe(key: Key, fn: () => void): () => void;

  /**
   * 查一个位置的**声明**（上游 `spec`，`registry.ts:476`）：占据者 `register({ children })` 里写了它才有。
   *
   * 这是「上游那段 `register` 到底跑了没」的唯一公共出口——`snapshot()` 只列**有 occupant** 的位置，
   * 声明了但还没有条目的位置在那边看不见。
   * @param key - 位置 key。
   * @returns 声明的 spec，或 `undefined`。
   */
  abstract readonly spec: SlotRegistry["spec"];

  /**
   * 观测条目崩溃（上游 `onEntryError`，`registry.ts:462`）。
   *
   * 上游 `extensions/cordis-client-runner` 的生产代码在用；我们不装那一行，但**面必须在**（红线④：
   * 上游包一旦装进我们体系就可能调它）。
   * @param fn - 崩溃回调。
   * @returns 退订函数。
   */
  abstract readonly onEntryError: SlotRegistry["onEntryError"];

  /**
   * 把某个 scope 的 store 实例绑到一代 ctx 上（上游 `bindStoreScope`，`registry.ts:386`）。
   *
   * **上游 `ui-session` 的生产代码在调它**（`client/ui-session/src/client/index.ts:492`）——以前我们只把它
   * 写成 `private`，靠 JS 不擦除私有性在 A 形态侥幸能调；那正是红线④要防的形态。
   * @param binding - 作用域身份与它的 owner ctx。
   */
  abstract readonly bindStoreScope: SlotRegistry["bindStoreScope"];
}

/**
 * **投影契约的双向守卫**（框架层红线④）：上游有的一条不许缺，我们多的一条不许有。
 *
 * 两个方向都必须 `true`，任何一边不成立就是编译错误（诊断会点名具体成员）。
 * 为什么双向：单向守卫只能抓「上游有、我们缺」；「我们多」在 dsh 形态下是 `undefined`，
 * 而类型上完全看不出来——`registerDynamic is not a function` 就是这么进的真机。
 *
 * 收敛前方向②红在 `keys` / `declared` / `registerDynamic` / `requireScope` / `scope` /
 * `subscribeScope` 六个成员上；它们现在已移出为独立 `@Injectable`（`SlotLedger` / `SlotScopes`），
 * 方向①补齐了 `spec` / `onEntryError` / `bindStoreScope`。两个方向现在都应绿。
 */
export type SlotsCoveredUpstream = AssertTrue<AssertCoveredStrict<SlotRegistry, Slots>>;

/** 见 {@link SlotsCoveredUpstream}：方向②（契约有、上游没有）。 */
export type SlotsNoExtraMembers = AssertTrue<AssertCoveredStrict<Slots, SlotRegistry>>;
