/**
 * 装配级判据：`SessionScopeContribution` 的**兜底前提**是「本链里没有 `ui-session` 行」。
 *
 * 它判断的依据只能是 `SlotScopes`（我们这条路的 adapter 台账）：上游 `SlotRegistry` 的读口是渲染器
 * 内部面 `_scopes`（`registry.ts:169`），服务面上没有 `scope` / `scopeOf`。所以两条用例分别钉：
 * 1. 无真实行 → 兜底装上 `session`（渲染前提成立）；
 * 2. 已有真实 adapter → 兜底**不装**（否则撞 `slot scope 'session' already has an adapter`）。
 *
 * 反方向的已知边界：「上游行自己装的 adapter 这里看不到」——那正是本行只在「本链里没有 `ui-session`」
 * 前提下成立的原因（见 `session-scope.contribution.ts` 的注释）。
 */
import { bootstrapApplication } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import {
  provideRenderer,
  Slot,
  SlotContribution,
  SlotScopes,
  Slots,
} from "@morlay/zephyr-app/client";
import { SessionScopeContribution } from "../session-scope.contribution.ts";

/** 一份「真实的」session adapter（形状无关，只验身份：装进去的是不是它）。 */
const realAdapter = { kind: "real" } as never;

/** 上游 `ui-session` 那一行的替身：只做「装一个 session adapter」这件事。 */
@Slot({ scope: { session: realAdapter } })
class RealSessionRow extends SlotContribution {}

describe("session scope 的兜底前提", { timeout: 20_000 }, () => {
  test("本链里没有 ui-session 行：兜底装上 session adapter", async () => {
    const app = await bootstrapApplication({
      providers: [...provideRenderer(), SessionScopeContribution],
    } as never);
    try {
      expect(
        app.get(SlotScopes).scopeOf("session"),
        "没有 ui-session 行时兜底必须装上：缺 session scope 渲染直接抛 SlotAssemblyError",
      ).toBeDefined();
      // 不是 `Slots.spec("session")`：`spec` 查的是**位置声明**，没有叫 session 的位置，那里永远是 undefined。
      expect(app.get(Slots).spec("session" as never), "没有叫 session 的位置").toBeUndefined();
    } finally {
      await app.dispose();
    }
  });

  test("已有真实 session adapter：兜底不装（不撞 already has an adapter）", async () => {
    const app = await bootstrapApplication({
      providers: [...provideRenderer(), RealSessionRow, SessionScopeContribution],
    } as never);
    try {
      expect(
        app.get(SlotScopes).scopeOf("session"),
        "先装的那个真实 adapter 必须还在（装两次会抛 slot scope already has an adapter）",
      ).toBe(realAdapter);
    } finally {
      await app.dispose();
    }
  });
});
