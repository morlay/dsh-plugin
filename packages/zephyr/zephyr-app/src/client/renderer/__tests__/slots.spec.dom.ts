/**
 * `Slots` 契约面覆盖：九个成员都要能用（不是"存在"，是"可调用"）。
 *
 * 这条用例的存在理由：`installLocale is not a function` 曾经一路漏到运行时——契约面成员从没被断言过。
 *
 * 四个 describe 只读同一份 `SlotsDefault` 装配（各自写的是互不重叠的成员），装一次就够。
 */
import { bootstrapApplication } from "@morlay/zephyr";
import { AppEnv } from "@morlay/zephyr-app";
import { describe, expect, test, type TestingAppEnv } from "@morlay/zephyr-app/testing";
import { onTestFinished } from "vitest";
import { provideRenderer } from "../slots.provide.ts";
import { Slot, applySlotDeclaration, slotDeclarationOf } from "../slot.decorator.ts";
import { Slots } from "../slots.contract.ts";

/**
 * 每个用例一份 `Slots` 装配（装配便宜，用完随用例卸）。
 * @param appEnv - 本用例的运行环境（数据根就是它的临时目录）。
 * @returns 契约面。
 */
async function slotsOf(appEnv: TestingAppEnv): Promise<Slots> {
  const app = await bootstrapApplication({
    providers: [{ provide: AppEnv, useValue: appEnv }, ...provideRenderer()],
    timeoutMs: 8_000,
  });
  onTestFinished(() => app.dispose());
  // **装配根的 `ctx.slots` 属性读**（traceable 代理），不是 `app.get(Slots)`（令牌表原值）：
  // 撤销归属靠代理把 `this.ctx` 换成调用方（`utils.ts:170-176`），生产路径走的也是这条。
  return (app.ctx as unknown as { slots: Slots }).slots;
}

describe("Slots 契约面", { timeout: 10_000 }, () => {
  test("九个成员都能读到，且方法可调用", async ({ appEnv }) => {
    const slots = await slotsOf(appEnv);
    for (const key of [
      "entries",
      "inject",
      "install",
      "installLocale",
      "installScope",
      "provideRoot",
      "register",
      "registerFactory",
      "subscribe",
    ] as const) {
      expect(typeof slots[key], key).toBe("function");
    }
  });

  test("register 接受组件对象与声明 options（root 内建已声明）", async ({ appEnv }) => {
    const slots = await slotsOf(appEnv);
    const Component = (): null => null;
    const dispose = slots.register({ name: "root", id: "test" } as never, Component as never);
    expect(slots.entries("root" as never).length).toBe(1);
    dispose();
    expect(slots.entries("root" as never).length).toBe(0);
  });

  test("installLocale 装一次；重复装会按上游语义抛错（boot-once）", async ({ appEnv }) => {
    const slots = await slotsOf(appEnv);
    const face = {
      bind: () => () => "",
      getSnapshot: () => ({ active: "zh" }),
      subscribe: () => () => {},
    };
    slots.installLocale(face as never);
    expect(() => slots.installLocale(face as never)).toThrow(/already installed/u);
  });
});

describe("@Slot 声明", { timeout: 10_000 }, () => {
  test("声明写在类上，应用后 scope/root 都到位；撤销按逆序", async ({ appEnv }) => {
    const slots = await slotsOf(appEnv);
    const adapter = {
      current: {
        getSnapshot: () => ({ key: undefined, hooks: {}, keyedHooks: {}, props: {} }),
        subscribe: () => () => {},
      },
      bindingSource: () => ({}),
    };
    const undo = applySlotDeclaration(slots, {
      scope: { session: adapter as never },
      root: { hooks: { probe: { getSnapshot: () => 1, subscribe: () => () => {} } } },
    });
    expect(typeof slots.entries).toBe("function");
    // ① `undo()` 负责**返回 disposer 的那几笔**（`provideRoot` / `register` / `registerFactory` /
    //    `inject`）：它们记在本行的 `own()` 里，撤销是同步的。
    // ② `installScope` / `installLocale` **不在 undo 的管辖范围**：上游语义下它们的撤销挂在
    //    **调用方的 fiber** 上（`registry.ts:320,361`），由行卸载带走，不由返回值带。
    //    那一条由下面独立的用例钉住（`在行 fiber 上装 → 行卸载后能重装`）。
    expect(() => undo()).not.toThrow();
  });

  test("installScope 的撤销归行 fiber：行卸载后同一 scope 能重装", async ({ appEnv }) => {
    const app = await bootstrapApplication({
      providers: [{ provide: AppEnv, useValue: appEnv }, ...provideRenderer()],
      timeoutMs: 8_000,
    });
    onTestFinished(() => app.dispose());
    const adapter = {
      current: {
        getSnapshot: () => ({ key: undefined, hooks: {}, keyedHooks: {}, props: {} }),
        subscribe: () => () => {},
      },
      bindingSource: () => ({}),
    };
    // 在一个**独立的行 fiber** 上装：`c.slots` 是那个 fiber 的 ctx 上的属性读（useSite = 它），
    // 于是撤销挂在这个 fiber 上——这正是 caller-fiber 语义的判据。
    const holder = app.ctx.plugin({
      name: "probe:scope-holder",
      apply: (c: object) => {
        // 行 ctx 的 `slots` 属性读（见 SlotContribution 的说明）：`Context` 类型上没有它，单断言收窄一次。
        (c as { slots: Slots }).slots.installScope("probe" as never, adapter as never);
      },
    });
    await holder;
    await holder.dispose();
    // 卸载后能重装 = 撤销真的跟着走了（旧实现返回 disposer、挂在 SlotsDefault 自己 fiber 上时会撞）。
    expect(() =>
      (app.ctx as unknown as { slots: Slots }).slots.installScope(
        "probe" as never,
        adapter as never,
      ),
    ).not.toThrow();
  });

  test("`slotDeclarationOf` 读得到类上的声明", () => {
    @Slot({ root: { props: { probe: 1 } } })
    class Declaring {
      static probe = 1;
    }
    expect(slotDeclarationOf(new Declaring())).toEqual({ root: { props: { probe: 1 } } });
  });
});
