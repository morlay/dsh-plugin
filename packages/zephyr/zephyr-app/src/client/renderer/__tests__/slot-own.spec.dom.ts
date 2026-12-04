/**
 * 判据：「登记即回滚」——贡献行往**别人的注册表**里写的东西，随本行 fiber 卸载一起撤掉。
 *
 * 为什么要有这条：`bootstrapApplication` 每行一个 fiber（`Lifecycle.onInit(ctx)` 与 `mountInstance`），
 * 所以一行会**卸载后重挂**（per-agent 装配、开发期换树都走同一条路）。行自己 provide 的服务随 fiber 消失，
 * 但注册进别人注册表的东西不会——基类不接住 `applySlotDeclaration()` 的撤销，下一次挂载就撞 `already registered`。
 *
 * 三个 describe 各守一件事：①声明里的贡献随卸载消失、②`own()` 逆序且幂等、③locale 面（现状）不在 `own()` 覆盖内。
 */
import { bootstrapApplication, mountRow, type App, type Context } from "@morlay/zephyr";
import { isObjectLike, propertyOf } from "../../shape.ts";
import { AppEnv } from "@morlay/zephyr-app";
import { describe, expect, test, type TestingAppEnv } from "@morlay/zephyr-app/testing";
import { onTestFinished } from "vitest";
import { Slots } from "../slots.contract.ts";
import { provideRenderer } from "../slots.provide.ts";
import { Slot, SlotContribution } from "../slot.decorator.ts";
import { ctxOfApp } from "./support/ctx-slots.ts";

/** 一条空的占位组件（本 spec 只看账本，不渲染）。 */
const Blank = (): null => null;

/**
 * 只装 `Slots`（贡献行的注入面）与本用例的运行环境。
 * @param appEnv - 本用例的运行环境（数据根就是它的临时目录）。
 * @returns app 与 slot 注册表。
 */
async function slotsOf(appEnv: TestingAppEnv): Promise<{ app: App; slots: Slots; ctx: Context }> {
  const app = await bootstrapApplication({
    providers: [{ provide: AppEnv, useValue: appEnv }, ...provideRenderer()],
    timeoutMs: 8_000,
  });
  onTestFinished(() => app.dispose());
  // 行挂在应用根 ctx 上（单行装配 `mountRow` 从装它的那个 ctx 读依赖）：与业务里的 per-agent 装配同一条路。
  return { app, slots: app.get(Slots), ctx: ctxOfApp(app) };
}

/** 声明里带一条 `root` 注册的贡献行：它写进的是**槽注册表**，不是自己的字段。 */
@Slot({
  // 只声明 `id`：上游 `register` 的 options 里也有个 `inject`（那是「懒组件」字段），与声明里的 `inject`
  //（等位置声明）同名不同义；这里不碰它。
  register: [{ at: "root", options: { id: "own-probe" }, component: Blank }],
})
class Registering extends SlotContribution {}

describe("登记即回滚：声明里的贡献", { timeout: 10_000 }, () => {
  test("挂载后注册表里有它，卸载后干净——同一行能再挂一次", async ({ appEnv }) => {
    const { slots, ctx } = await slotsOf(appEnv);
    const first = await mountRow(ctx, Registering);
    expect(slots.entries("root").length, "挂上后别人的注册表里必须有这一条").toBe(1);

    await first.dispose();
    expect(slots.entries("root").length, "卸载后不许留在别人的注册表里").toBe(0);

    // 判据的落点：重挂不撞 `already registered`——这正是「活过自己 fiber」造成的症状。
    const second = await mountRow(ctx, Registering);
    expect(slots.entries("root").length, "重挂必须照常装上").toBe(1);
    await second.dispose();
    expect(slots.entries("root").length).toBe(0);
  });
});

describe("own()：逆序与幂等", { timeout: 10_000 }, () => {
  test("两条 disposer 逆序回滚（后登记的先撤），重复 onDispose 不重跑", async ({ appEnv }) => {
    const { ctx } = await slotsOf(appEnv);
    const calls: string[] = [];

    // 登记顺序 = 安装顺序（`first` 先装），所以撤销必须反着来：`second` 先撤。
    @Slot({})
    class Ordered extends SlotContribution {
      slotRoot(): { props: Record<string, unknown> } {
        this.own(() => calls.push("first"));
        this.own(() => calls.push("second"));
        return { props: {} };
      }
    }

    const mounted = await mountRow(ctx, Ordered);
    expect(calls, "没卸载就撤 = 把在用的登记撤了").toEqual([]);

    await mounted.dispose();
    expect(calls, "逆序：后登记的先撤").toEqual(["second", "first"]);

    // 行实例的生命周期方法：`mountRow` 给的是实例本身，方法名是 `Lifecycle` 的约定（按名字取，判过再调）。
    const { instance } = mounted;
    if (!isObjectLike(instance)) throw new Error("[spec] 行实例不是对象");
    const onDispose = propertyOf(instance, "onDispose");
    if (typeof onDispose !== "function") throw new Error("[spec] 行实例没有 onDispose");
    Reflect.apply(onDispose, instance, []);
    expect(calls, "onDispose 幂等：第二条不许再跑一遍").toEqual(["second", "first"]);
  });
});

describe("locale 面也随卸载撤掉", { timeout: 10_000 }, () => {
  test("locale 行的注册与 locale 面都随卸载撤掉 → 同一行能再挂一次", async ({ appEnv }) => {
    const { slots, ctx } = await slotsOf(appEnv);
    const face: Parameters<Slots["installLocale"]>[0] = {
      bind: () => () => "",
      getSnapshot: () => ({ revision: 1 }),
      subscribe: () => () => {},
    };

    @Slot({
      locale: face,
      register: [{ at: "root", options: { id: "locale-probe" }, component: Blank }],
    })
    class LocaleRow extends SlotContribution {}

    const first = await mountRow(ctx, LocaleRow);
    await first.dispose();
    expect(slots.entries("root").length, "注册表里的那一条照常撤回").toBe(0);

    // 判据的落点：`installLocale` 的撤销也进 `own()`，于是重挂不再撞 boot-once。
    const second = await mountRow(ctx, LocaleRow);
    expect(slots.entries("root").length, "重挂必须照常装上").toBe(1);
    await second.dispose();
    expect(slots.entries("root").length).toBe(0);
  });
});