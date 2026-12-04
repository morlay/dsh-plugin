/**
 * 判据：挂载时**发布文档级标准 props**（`useDocumentPortal` / `useDocumentViewport`）。
 *
 * 上游 `ui-renderer` 的组件按 `GlobalStandardProps` 读这两个 hook（`ui-renderer/src/client/index.ts` 的
 * `declare module … GlobalStandardProps`），它们由挂载时的 `slots.provideRoot({ props })` 提供
 * （`renderer.ts:80-83`）。漏了这条，任何读到它们的座位在真机里直接崩：
 * `TypeError: useDocumentPortal is not a function`（本次是 `conversation.session.header.lineage`）。
 *
 * 判据落在**组件入参**上：座位组件拿到的 props 里这两个必须是函数——那正是上游组件调它们的地方。
 */
import { bootstrapApplication } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { createElement, type ReactNode } from "react";
import { vi } from "vitest";
import { provideAbsentScope } from "../../../testing/absent-scope.ts";
import { provideRenderer } from "../slots.provide.ts";
import { registerAtRuntime } from "../slot-registration.ts";
import { Slots } from "../slots.contract.ts";
import { UiRenderer } from "../ui-renderer.contract.ts";

/** 座位组件：把两个文档级 hook 的**类型**报成可断言的属性。 */
function DocumentPropsProbe(props: {
  readonly useDocumentPortal?: unknown;
  readonly useDocumentViewport?: unknown;
}): ReactNode {
  const portal = typeof props.useDocumentPortal === "function";
  const viewport = typeof props.useDocumentViewport === "function";
  return createElement("span", { "data-document-props": `${String(portal)}/${String(viewport)}` });
}

/** 根位置的占据者：声明并渲染 `conversation.input.left`。 */
function Shell(props: { renderSlot?: (name: string) => ReactNode }): ReactNode {
  return createElement("div", { "data-shell": "" }, props.renderSlot?.("conversation.input.left"));
}

describe("挂载时发布文档级标准 props", { timeout: 30_000 }, () => {
  test("座位组件从 props 读得到 `useDocumentPortal` / `useDocumentViewport`", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const container = document.getElementById("root");
    if (container === null) throw new Error("夹具缺 #root");
    const app = await bootstrapApplication({
      providers: [...provideRenderer(), ...provideAbsentScope()],
      timeoutMs: 10_000,
    });
    try {
      const slots = app.get(Slots);
      registerAtRuntime(
        slots,
        {
          name: "root",
          id: "document-props-shell",
          children: { "conversation.input.left": { kind: "list", scope: "root" } },
        },
        Shell,
      );
      registerAtRuntime(
        slots,
        // `scope` 不在这里：它是位置**声明**（`children` 那一格）的一部分，不是注册选项。
        { name: "conversation.input.left", id: "document-props-probe" },
        DocumentPropsProbe,
      );
      const unmount = app.get(UiRenderer).mount(container);
      try {
        await vi.waitFor(
          () => {
            expect(container.innerHTML).toContain('data-document-props="true/true"');
          },
          { timeout: 10_000, interval: 20 },
        );
      } finally {
        unmount();
      }
    } finally {
      await app.dispose();
    }
  });
});
