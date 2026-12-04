/**
 * 判据：**视图实例不能只靠 React context 传**（真机 dsh 形态的回归）。
 *
 * dsh 形态下渲染树由上游 `ui-renderer` 行建（`vendor/…/ui-renderer/src/client/index.ts:55-62` →
 * `renderer.ts:73`），**不经过**我们的 `UiRendererDefault.mount`，所以 `ViewInstanceScope.Provider` 不存在。
 * 旧实现只从 context 取表 → `useContext` 拿到 `undefined` → 真机报「不是装配好的 provider」。
 *
 * 上游唯一稳定的通道是注册项的 `inject` face：它的返回值被原样撒成组件 props
 * （`scoped-slots.tsx:172-185`）。这条用例走**完整装配**（`@SlotView` 自己注册）+ **上游渲染路径**
 * （`buildRenderApp` + `createRoot`，不包任何 Provider），等价于真机。
 */
import { buildRenderApp } from "@deepseek-ai/dsh-client-ui-renderer/src/client/app.tsx";
import { bootstrapApplication, inject, Injectable } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";
import { provideAbsentScope } from "../../../testing/absent-scope.ts";
import { provideRenderer } from "../slots.provide.ts";
import { VIEW_INSTANCE_PROP, viewInstanceFace, viewInstanceFromProps } from "../view-instances.ts";
import { SlotProvider, SlotView, SlotViewBase } from "../slot-view.tsx";
import { Slots } from "../slots.contract.ts";
import { registerAtRuntime } from "../slot-registration.ts";
import { ctxOfApp } from "./support/ctx-slots.ts";

/** 视图的注入依赖：用例据它判断渲染的是哪个装配的实例。 */
@Injectable()
abstract class ViewProbe {
  abstract readonly label: string;
}

/**
 * composer 工具行左侧位置（与真机上那条同形：list）。
 *
 * **必须 `extends SlotViewBase`**：注册不是装饰器做的，是基类 `onInit` 做的——不继承就只剩一个
 * 带元数据的类，永远不会注册（真机上 `session-mode-seat.view.tsx` 就是 `extends ConversationInputLeftSlot`）。
 */
@SlotProvider({ name: "conversation.input.left", multi: true, scope: "root" })
abstract class InputLeftSlot extends SlotViewBase {}

/** 金丝雀视图。 */
@SlotView()
class ProbeView extends InputLeftSlot {
  readonly probe = inject(ViewProbe);

  render(): ReactNode {
    return createElement("span", { "data-probe": "" }, this.probe.label);
  }
}

/** 根位置的占据者：声明并渲染 `conversation.input.left`。 */
function Shell(props: { renderSlot?: (name: string) => ReactNode }): ReactNode {
  return createElement("div", { "data-shell": "" }, props.renderSlot?.("conversation.input.left"));
}

describe(
  "视图实例经 inject face 的 props 传递（不依赖 React context）",
  { timeout: 30_000 },
  () => {
    test("上游渲染路径（不包 ViewInstanceScope.Provider）下视图渲染出内容", async () => {
      document.body.innerHTML = '<div id="root"></div>';
      const container = document.getElementById("root");
      if (container === null) throw new Error("夹具缺 #root");

      const app = await bootstrapApplication({
        providers: [
          { provide: ViewProbe, useValue: { label: "upstream-path" } },
          ...provideRenderer(),
          ...provideAbsentScope(),
          ProbeView,
        ],
        timeoutMs: 10_000,
      });
      try {
        const slots = app.get(Slots);
        // 根位置声明 `conversation.input.left`：`@SlotView` 的 `inject` 到此才落注册。
        registerAtRuntime(
          slots,
          {
            name: "root",
            id: "probe-shell",
            children: { "conversation.input.left": { kind: "list", scope: "root" } },
          },
          Shell,
        );
        // 注册必须真的落地（那是 inject face 能被撒出去的前提）。
        await vi.waitFor(
          () => {
            expect(
              slots.entries("conversation.input.left").length,
              "视图必须注册进位置",
            ).toBe(1);
          },
          { timeout: 5_000, interval: 10 },
        );
        // **上游的挂载路径**：`buildRenderApp` + `createRoot`，**不包**任何 Provider。
        // 上游 `buildRenderApp` 只读 `ctx.slots`：交本包的 ctx（同一份装配根），不再造一个假 ctx。
        const render = buildRenderApp({ ctx: ctxOfApp(app) });
        const root = createRoot(container);
        root.render(
          createElement(function Root(): ReactNode {
            return render();
          }),
        );
        try {
          await vi.waitFor(
            () => {
              expect(container.innerHTML, "视图必须渲染出自己的内容（不是被吞掉的空态）").toContain(
                "upstream-path",
              );
            },
            { timeout: 10_000, interval: 20 },
          );
        } finally {
          root.unmount();
        }
      } finally {
        await app.dispose();
      }
    });

    test("没有 inject face 时**响亮失败**（不静默渲染成空态）", () => {
      expect(() => viewInstanceFromProps({}, { name: "ProbeView" })).toThrow(/没带视图实例/u);
      expect(() => viewInstanceFromProps(undefined, { name: "ProbeView" })).toThrow(
        /没带视图实例/u,
      );
    });

    test("face 只有一个键（渲染器原样撒成 props，多键会污染组件入参）", () => {
      expect(Object.keys(viewInstanceFace({ marker: 1 }))).toEqual([VIEW_INSTANCE_PROP]);
    });
  },
);
