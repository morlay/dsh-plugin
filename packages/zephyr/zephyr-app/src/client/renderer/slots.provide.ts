// 渲染面的**装配行**：`slots` 本体 + 两个适配面（`SlotLedger` / `SlotScopes`）+ 渲染器安装。
//
// 三个额外行都是**适配层**（红线④）：上游 `SlotRegistry` 的服务面上没有它们，所以它们独立成
// `@Injectable`、由这一侧的装配提供实现。dsh 形态下不装本清单，它们自然不存在——消费方一律
// `inject.optional`。
import { createSlotRenderer } from "@deepseek-ai/dsh-client-ui-renderer/src/client/scoped-slots.tsx";
import type { SlotScopeAdapter } from "@deepseek-ai/dsh-client-ui-slots/client";
import { Injectable, provide, inject, type OnInit } from "@morlay/zephyr";
import { SlotLedger } from "./slot-ledger.contract.ts";
import { Slots } from "./slots.contract.ts";
import { SlotScopes } from "./slot-scopes.contract.ts";
import { SlotsDefault, SlotsRegistry } from "./slots.service.ts";
import { UiRendererDefault } from "./ui-renderer.service.ts";

/** `SlotLedger` 的实现：台账就是 `SlotsDefault` 里那张 `seenKeys`（同一份事实，只有一个 owner）。 */
@Injectable()
export class SlotLedgerDefault extends SlotLedger {
  private readonly slots = inject(Slots);

  /** 经 **L2**（`@Slot` / `@SlotView` / `SlotViews.install`）注册过的位置 key。 */
  private readonly registered = new Set<string>();

  /** L2 注册时登记一笔（它不是契约成员：只有我们这层的装配点会调）。 */
  seen(key: string): void {
    this.registered.add(key);
  }

  keys(): readonly string[] {
    return [...this.registered].sort((a, b) => a.localeCompare(b));
  }

  declared(name: string): boolean {
    // 声明查上游 `spec`（同一份事实，不另建台账）。
    return this.slots.spec(name as never) !== undefined;
  }
}

/**
 * `SlotScopes` 的实现（适配层）：{@link SlotsRegistry} 那张台账的投影。
 *
 * 台账的写入口只有一处（`SlotsRegistry.installScope`），所以这里不再有 `record`：两份写入口迟早分叉。
 */
@Injectable()
export class SlotScopesDefault extends SlotScopes implements OnInit {
  private readonly slots = inject(Slots);

  /** 台账本体（`onInit` 时定下来；装配期拿到的就是 `slots` 服务自己）。 */
  private registry!: SlotsRegistry;

  /**
   * 认形态：本契约与台账实现只在「`slots` 是我们这条接管（`SlotsRegistry`）」的装配里存在。
   *
   * 反过来（装了 `SlotScopesDefault` 却没装 `SlotsDefault`）是装配错：退化成空台账的后果是
   * 「右栏空着、控制台干净」——查八轮的那个症状，所以这里 fail loud。
   */
  onInit(): void {
    if (!(this.slots instanceof SlotsRegistry))
      throw new Error(
        `slotScopes 的 slots 不是 ${SlotsRegistry.name}（拿到 ${this.slots?.constructor?.name}）：` +
          "这一面只在 provideRenderer() 的清单里有台账，单独装 SlotScopesDefault 会让它恒空",
      );
    this.registry = this.slots;
  }

  scopeOf(name: string): SlotScopeAdapter | undefined {
    return this.registry.scopeOf(name);
  }

  onScopeChange(scope: string, listener: () => void): () => void {
    return this.registry.onScopeChange(scope, listener);
  }
}

/**
 * 装渲染器（一次，boot-once）。
 *
 * 为什么是独立一行而不是 `SlotsDefault.onInit` 里：上游 `ui-renderer` 行自己在 `apply` 里
 * `slots.install(createSlotRenderer())`——渲染器由**装配**决定装哪一份，不是 L1 的职责。
 * 我们这份装配要装我们的那一次，就显式列一行。
 */
@Injectable()
export class SlotRendererInstaller implements OnInit {
  private readonly slots = inject(Slots);

  onInit(): void {
    // 用上游 `SlotRenderer`：keyed 位置的 `entryKey`、`session`/`session-maybe` 的 scope kit、
    // factory 渲染、locale 的 `t` 它都实现了；自写那份一直在补这些漏。
    this.slots.install(createSlotRenderer());
  }
}

/**
 * 渲染面：槽注册表（上游语义）+ 两个适配面 + 渲染器安装 + 应用挂载。
 *
 * `session` scope 的 adapter 由**业务行**提供（`ui-session`）；最小装配显式装
 * `@morlay/zephyr-app/testing` 的 `provideAbsentScope()`（以前是 L1 静默兜底，已移出）。
 * @returns provider 清单。
 */
export const provideRenderer = provide([
  SlotsDefault,
  SlotLedgerDefault,
  SlotScopesDefault,
  SlotRendererInstaller,
  UiRendererDefault,
]);
