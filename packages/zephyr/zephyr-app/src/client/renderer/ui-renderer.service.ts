// 应用挂载：自实现。上游 `apply` 里的 `uiRenderer.mount` 只是
// `mountApp(container, buildRenderApp({ ctx }))`，而 `mountApp` 是它的私有函数——
// 我们直接用 `react-dom/client` 做同样的事（`buildRenderApp` 是公开的）。
import { buildRenderApp } from "@deepseek-ai/dsh-client-ui-renderer/src/client/app.tsx";
import { createDocumentPortal } from "@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx";
import { bindDocumentViewport } from "@deepseek-ai/dsh-client-ui-renderer/src/client/document-viewport.ts";
import { inject, Injectable, type OnInit } from "@morlay/zephyr";
import { createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Slots } from "./slots.contract.ts";
import { UiRenderer } from "./ui-renderer.contract.ts";
import { ViewInstanceScope, viewInstancesOf } from "./view-instances.ts";

@Injectable()
export class UiRendererDefault extends UiRenderer implements OnInit {
  private readonly slots = inject(Slots);

  onInit(): void {
    // 挂载时才需要 ctx：`buildRenderApp` 只读 `ctx.slots`，用最小适配即可。
  }

  mount(container: HTMLElement): () => void {
    // 文档级标准 props（`useDocumentPortal` / `useDocumentViewport`）：上游 `UiRenderer.mount` 在挂载时用
    // `slots.provideRoot({ props })` 发出去（`ui-renderer/src/client/renderer.ts:80-83`），组件侧按 GlobalStandardProps
    // 读它们——没有就是 `TypeError: useDocumentPortal is not a function`（`conversation.session.header.lineage`
    // 这类座位直接崩掉）。两个工厂是上游的内部实现（`./src/*` 出口），语义照抄：每挂载一次造一份 portal 与 viewport 绑定。
    const page = container.ownerDocument;
    const Portal = createDocumentPortal(page);
    const releaseDocumentProps = this.slots.provideRoot({
      props: { useDocumentPortal: () => Portal, useDocumentViewport: bindDocumentViewport(page) },
    });
    const render = buildRenderApp({ ctx: { slots: this.slots } as never });
    // 包一层**具名组件**：`render()` 必须在 React 渲染期调用（`renderRoot` 返回的元素树里
    // 有 hooks，非渲染期求值会让 `useContext` 读到 null dispatcher）。
    function Root(): ReactNode {
      return render() as ReactNode;
    }
    const root = createRoot(container);
    // 视图实例表按**本次装配**提供：组件靠上下文取自己 app 的实例（不是模块级的类静态槽）。
    root.render(
      createElement(
        ViewInstanceScope.Provider,
        { value: viewInstancesOf(this.slots) },
        createElement(Root),
      ),
    );
    return () => {
      try {
        root.unmount();
      } finally {
        releaseDocumentProps();
      }
    };
  }
}
