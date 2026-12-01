// 导入的取消按钮：导入在途时出现，点了把取消信号交给动作面，提示换成「已取消」。
//
// 页面只认识注入面（`ConversationManagerFace`）：信号怎么变成 `sessionAdmin/cancel` 是控制器的事
// （那一条在 `conversation-manager.controller.spec.dom.ts` 里钉），这里钉的是页面这一侧的形状。
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { vi } from "vitest";
import { ConversationManagerPage } from "../conversation-manager-page.tsx";
import { ConversationManagerRequestError } from "../conversation-manager.controller.ts";
import type { ConversationImportOptions } from "../conversation-manager.controller.ts";
import { zh } from "../locales.ts";
import type { ConversationManagerKey } from "../locales.ts";

const t = ((key: ConversationManagerKey, args?: Record<string, unknown>) => {
  const template: string = zh[key] ?? key;
  return args === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (_match: string, name: string) => String(args[name]));
}) as never;

// 页面的动作面替身：只把导入那条换成「等取消」的，其余给空实现。
function facesWith(options: {
  importZip: (file: File, o?: ConversationImportOptions) => Promise<string>;
}) {
  return {
    listRows: vi.fn(async () => ({ items: [], total: 0, page: 1, pageSize: 20 })),
    archive: vi.fn(async () => undefined),
    unarchive: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    bulkDelete: vi.fn(async () => ({ items: [] })),
    exportZip: vi.fn(async () => undefined),
    exportFiltered: vi.fn(async () => ({ items: [] })),
    importZip: vi.fn(options.importZip),
    importMany: vi.fn(async () => ({ items: [] })),
    loadUsage: vi.fn(async () => ({
      totals: {
        turns: 0,
        steps: 0,
        userInputs: 0,
        toolCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      },
      subagent: {
        turns: 0,
        steps: 0,
        userInputs: 0,
        toolCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      },
      human: {
        turns: 0,
        steps: 0,
        userInputs: 0,
        toolCalls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
      },
      buckets: [],
      sessions: [],
    })),
  };
}

function renderPage(faces: ReturnType<typeof facesWith>): HTMLElement {
  const Page = ConversationManagerPage as unknown as (props: Record<string, unknown>) => ReactNode;
  return render(<Page t={t} {...faces} />).container;
}

describe("对话管理页：导入的取消", () => {
  test("导入在途时出现取消按钮，点了就取消并给「已取消」提示", async () => {
    let sawSignal: AbortSignal | undefined;
    const faces = facesWith({
      importZip: async (_file, options) => {
        sawSignal = options?.signal;
        // 取消之前一直是「在写入」：模拟宿主的导入长任务。
        return await new Promise<string>((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            reject(new ConversationManagerRequestError("cancelled", "SESSION_IMPORT_CANCELLED"));
          });
        });
      },
    });
    const container = renderPage(faces);
    await waitFor(() => {
      expect(screen.queryByText(zh.loading)).toBeNull();
    });

    const input = container.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("missing file input");
    fireEvent.change(input, {
      target: { files: [new File([new Uint8Array([1, 2, 3])], "session.zip")] },
    });

    // 在途：阶段提示与取消按钮同时在场。
    const cancel = await screen.findByRole("button", { name: zh["import.cancel"] });
    expect(screen.getByText(zh["import.reading"])).toBeTruthy();
    expect(sawSignal).toBeDefined();

    fireEvent.click(cancel);
    await waitFor(() => {
      expect(screen.getByText(zh["import.cancelled"])).toBeTruthy();
    });
    // 收口之后取消按钮不再出现（它只服务在途那一次）。
    expect(container.querySelector('[data-action="import-cancel"]')).toBeNull();
  });

  test("不在导入时没有取消按钮（它不是一个常态的空按钮）", async () => {
    const container = renderPage(facesWith({ importZip: async () => "session-new" }));
    await waitFor(() => {
      expect(screen.queryByText(zh.loading)).toBeNull();
    });
    expect(container.querySelector('[data-action="import-cancel"]')).toBeNull();
  });
});
