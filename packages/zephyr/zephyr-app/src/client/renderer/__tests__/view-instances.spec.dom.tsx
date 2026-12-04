/**
 * 判据：视图实例按**装配**隔离——同进程里第二次装配不许顶掉第一次的实例。
 *
 * 为什么要有这条：`@View` / `@SlotView` 的包装组件是模块级函数，它按类找实例；实例若挂在类上
 * （`Symbol.for` 的静态槽），第二次装配就覆盖第一次挂的那一份，第一次装配之后渲染出来的
 * 组件、`inject` 依赖、`viewProps` 全是别人的——多窗口 / 多装配里最难查的一类。
 *
 * 顺序即判据：**先装 A、再装 B、最后才挂 A**。A 的首次渲染发生在 B 覆盖之后，所以这条能红。
 */
import { bootstrapApplication, inject, Injectable } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { registerAtRuntime } from "../slot-registration.ts";
import { Slots } from "../slots.contract.ts";
import { provideAbsentScope } from "../../../testing/absent-scope.ts";
import { provideRenderer } from "../slots.provide.ts";
import { View } from "../view.tsx";
import { UiRenderer } from "../ui-renderer.contract.ts";
import { viewInstancesOf } from "../view-instances.ts";

/** 每次装配给一个不同的值：视图把它渲染出来，用例据此判断「读到的是谁」。 */
@Injectable()
abstract class ProbeTag {
  abstract readonly tag: string;
}

/** 位置：`probe.area`（由用例里的根位置占据者声明）。 */
@View({ name: "probe.area" })
abstract class ProbePosition {}

/** 贡献：把本 app 的 `ProbeTag` 渲染出来。 */
@View()
class ProbeArea extends ProbePosition {
  private readonly probe = inject(ProbeTag);

  render() {
    return <span data-probe-area="">{this.probe.tag}</span>;
  }
}

/** 根位置的占据者：声明 `probe.area` 并渲染它。 */
function Shell(props: { renderSlot?: (name: string) => ReactNode }): ReactNode {
  return <div data-probe-shell="">{props.renderSlot?.("probe.area")}</div>;
}

/**
 * 装一个应用并挂载：`tag` 是这次装配的身份，容器是它自己的挂载点。
 * @param tag - 本次装配的 `ProbeTag` 值。
 * @returns app、slots 与卸载函数。
 */
async function boot(tag: string) {
  document.body.insertAdjacentHTML("beforeend", `<div id="root-${tag}"></div>`);
  const container = document.getElementById(`root-${tag}`);
  if (container === null) throw new Error("夹具缺挂载点");
  const app = await bootstrapApplication({
    providers: [
      { provide: ProbeTag, useValue: { tag } },
      ...provideRenderer(),
      // `session-maybe` 由 `renderRoot` 无条件包：没有 adapter 会抛（L1 不再静默兜底）。
      ...provideAbsentScope(),
      ProbeArea,
    ],
    timeoutMs: 10_000,
  });
  const slots = app.get(Slots);
  registerAtRuntime(
    slots,
    {
      name: "root",
      id: `probe-shell-${tag}`,
      children: { "probe.area": { kind: "single", scope: "root" } },
    },
    Shell,
  );
  const unmount = app.get(UiRenderer).mount(container);
  return { app, slots, container, unmount };
}

describe("视图实例按装配隔离", { timeout: 30_000 }, () => {
  test("先装 A、再装 B、最后挂 A：A 仍渲染自己的实例", async () => {
    document.body.innerHTML = "";
    const a = await boot("A");
    const b = await boot("B");
    try {
      // 两张表是两个对象（隔离的载体；表内身份由下面的渲染面断言）。
      expect(viewInstancesOf(a.slots), "每次装配一张自己的表").not.toBe(viewInstancesOf(b.slots));
      // 渲染面：A 在 B 装配之后才首次渲染，读到的必须是 A 自己的实例。
      await vi.waitFor(
        () => {
          expect(a.container.innerHTML, "A 渲染自己的").toContain("A");
          expect(b.container.innerHTML, "B 渲染自己的").toContain("B");
        },
        { timeout: 5_000, interval: 10 },
      );
      expect(a.container.innerHTML, "A 不许读到 B 的实例").not.toContain(">B<");
    } finally {
      a.unmount();
      b.unmount();
      await a.app.dispose();
      await b.app.dispose();
    }
  });
});
