/**
 * 装配级判据：`SessionScopeContribution`（`session` scope 的兜底）**不靠清单行序**。
 *
 * 三条分别钉：
 * 1. 本链里没有 `ui-session` 行 → 兜底装上（缺 `session` scope，渲染直接抛 `SlotAssemblyError`）；
 * 2. 有真 adapter → 兜底让位（否则撞 `slot scope 'session' already has an adapter`）；
 * 3. **兜底行写在清单前面也照样成立**（排序边 `inject.optional(UiSession)` 把它排到真行之后）。
 *
 * 第 3 条是这次加的重点：没有排序边时，行序一反就要么撞车（兜底先装空投影，真行随后装不上），
 * 要么静默留下空投影（真 adapter 顶不掉它）——后者正是「有会话、右栏却恒空」那条链。
 * `rightbar-seats.spec.dom.tsx` 用两种行序钉**渲染**，这里用两种行序钉**scope 归属**。
 */
import { bootstrapApplication, inject, Injectable } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import {
  provideRenderer,
  Slot,
  SlotContribution,
  SlotScopes,
  Slots,
} from "@morlay/zephyr-app/client";
import type { SlotScopeAdapter } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { StandardSourceBinding } from "@deepseek-ai/dsh-client-ui-slots/client";
import { UiSession } from "../../contract/index.ts";
import { methodOf } from "./support/private-face.ts";
import { SessionScopeContribution } from "../session-scope.contribution.ts";

/** 一份空的标准源绑定：scope 里没有选中时上游读到的就是它（本 spec 不渲染，只要形状成立）。 */
const ABSENT_BINDING: StandardSourceBinding = { key: undefined, hooks: {}, keyedHooks: {}, props: {} };

/**
 * 一份「真实的」session adapter：按上游 `SlotScopeAdapter` 给两个成员（本 spec 只验身份：装进去的是不是它）。
 */
const realAdapter: SlotScopeAdapter = {
  current: { getSnapshot: () => ABSENT_BINDING, subscribe: () => () => {} },
  bindingSource: () => ({ getSnapshot: () => ABSENT_BINDING, subscribe: () => () => {} }),
};

/**
 * 上游 `ui-session` 那一行的替身：**既有 `UiSession` 令牌，又装 session adapter**。
 *
 * 两者必须同一行：排序边靠令牌找人，装 adapter 是那一行 `onInit` 做的事
 * （真行见 `session-layout.ts` → 上游 `client/index.ts:633`）。拆成两行就验不到「谁先跑」。
 */
@Injectable()
class RealSessionRow extends UiSession {
  private readonly slots = inject(Slots);

  onInit(): void {
    this.slots.installScope("session", realAdapter);
  }
}

/**
 * 只装 adapter、不带令牌的行：验「有真 adapter 但没有 `ui-session` 令牌」时兜底也认账。
 */
@Slot({ scope: { session: realAdapter } })
class AdapterOnlyRow extends SlotContribution {}

describe("session scope 的兜底", { timeout: 20_000 }, () => {
  test("本链里没有 ui-session 行：兜底装上 session adapter", async () => {
    const app = await bootstrapApplication({
      providers: [...provideRenderer(), SessionScopeContribution],
    });
    try {
      expect(
        app.get(SlotScopes).scopeOf("session"),
        "没有 ui-session 行时兜底必须装上：缺 session scope 渲染直接抛 SlotAssemblyError",
      ).toBeDefined();
      // 不是 `Slots.spec("session")`：`spec` 查的是**位置声明**，没有叫 session 的位置，那里永远是 undefined。
      // `spec` 的键受 `SlotMap` 约束（没有 `session` 这个位置）：按上游 `SlotRegistry.spec` 的签名动态调一次。
      const slots = app.get(Slots);
      const spec = methodOf(slots, "spec", "Slots");
      expect(Reflect.apply(spec, slots, ["session"]), "没有叫 session 的位置").toBeUndefined();
    } finally {
      await app.dispose();
    }
  });

  test("已有真实 adapter：兜底不装（不撞 already has an adapter）", async () => {
    const app = await bootstrapApplication({
      providers: [...provideRenderer(), AdapterOnlyRow, SessionScopeContribution],
    });
    try {
      expect(
        app.get(SlotScopes).scopeOf("session"),
        "先装的那个真实 adapter 必须还在（装两次会抛 slot scope already has an adapter）",
      ).toBe(realAdapter);
    } finally {
      await app.dispose();
    }
  });

  test("兜底行写在清单**前面**也成立：排序边把它排到 ui-session 行之后", async () => {
    const app = await bootstrapApplication({
      // 顺序是**故意反的**：没有排序边时这一份清单会在 `RealSessionRow.onInit` 撞
      // `slot scope 'session' already has an adapter`（兜底先占了 scope）。
      providers: [...provideRenderer(), SessionScopeContribution, RealSessionRow],
    });
    try {
      expect(
        app.get(SlotScopes).scopeOf("session"),
        "兜底抢在真实行之前装了空投影：排序边（inject.optional(UiSession)）没生效",
      ).toBe(realAdapter);
    } finally {
      await app.dispose();
    }
  });
});

/** 只带 `UiSession` 令牌、**不装** adapter 的行：模拟「台账漏记了 ui-session 那一笔」。 */
@Injectable()
class TokenOnlyRow extends UiSession {}

describe("session scope 的兜底：台账漏记时 fail loud", { timeout: 20_000 }, () => {
  test("ui-session 行在、台账里却没有它的 adapter：抛，不静默装空投影", async () => {
    let error: unknown;
    try {
      const app = await bootstrapApplication({
        providers: [...provideRenderer(), SessionScopeContribution, TokenOnlyRow],
      });
      await app.dispose();
    } catch (caught) {
      error = caught;
    }
    // 静默装空投影的症状是「有会话、右栏恒空」——正是右栏排查八轮的那条链，所以这里必须抛。
    expect(String(error), "台账漏记时必须抛，不能默默占掉 session scope").toContain(
      "没进 SlotScopes 台账",
    );
  });
});
