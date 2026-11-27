// 入口门控：撤回要「该轮有 turn/start + 有文本块」，重试要「该轮闭合 + 有 turn/start」。
// 两个入口都先弹确认，再把动作与它的锚点（该轮 turn/start 的 seq）交给注入的动作面。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { vi } from "vitest";
import { UserMessageNodeView } from "../user-message.view.tsx";
import { zh } from "../locales.ts";

const t = ((key: string) => key) as never;

// 动作行文案来自本包字典（`locales.ts`）：这里给真字典，断言才落得住。
function editorT(key: keyof typeof zh, params?: Record<string, unknown>): string {
  const template = zh[key];
  if (params === undefined) return template;
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replace("{" + name + "}", String(value)),
    template,
  );
}

// 一轮的位置事实：`start` 是该轮 `turn/start` 那条事件（锚点从它来），`status` 决定能不能重试。
function turnOf(options: { status: 'open' | 'closed'; startSeq?: number }): unknown {
  return {
    kind: "turn",
    turn: {
      turn: 1,
      status: options.status,
      ...(options.startSeq === undefined
        ? {}
        : { start: { type: "turn/start", seq: options.startSeq, time: 0, data: { turn: 1 } } }),
    },
  };
}

function nodeOf(options: {
  content?: readonly unknown[];
  location?: unknown;
  anchorSeq?: number;
}) {
  return {
    key: "user:4",
    kind: "user",
    id: "user-1",
    target: "chat",
    anchorSeq: options.anchorSeq ?? 4,
    visibility: "visible",
    location: options.location ?? turnOf({ status: "closed", startSeq: 3 }),
    data: {
      kind: "user",
      seq: options.anchorSeq ?? 4,
      time: 4,
      content: options.content ?? [{ type: "text", text: "hello" }],
      source: { kind: "user" },
    },
  };
}

interface Spies {
  recall: ReturnType<typeof vi.fn>;
  retry: ReturnType<typeof vi.fn>;
}

function faces(): Spies {
  return {
    recall: vi.fn(async () => true),
    retry: vi.fn(async () => true),
  };
}

function renderNode(node: unknown, spies: Spies): void {
  // keyed 渲染器的 props 由 slot 面注入：这里只给门控逻辑关心的那几个。
  const View = UserMessageNodeView as unknown as (props: Record<string, unknown>) => ReactNode;
  render(
    <View
      node={node}
      renderFactorySlot={() => <span data-testid="user-content" />}
      loadImage={() => undefined}
      t={t}
      editorT={editorT}
      recall={spies.recall}
      retry={spies.retry}
    />,
  );
}

describe("UserMessageNodeView 的入口门控", () => {
  test("动作失败时在消息行上给可读反馈，而不是什么都没发生", async () => {
    const spies = faces();
    spies.recall.mockResolvedValueOnce(false);
    renderNode(nodeOf({}), spies);

    fireEvent.click(screen.getByLabelText("编辑"));
    fireEvent.click(screen.getByText("撤回并编辑"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(zh["action.failed"]);
  });

  test("动作在途时确认按钮禁用并标 aria-busy，不可重复触发", async () => {
    const gate = Promise.withResolvers<boolean>();
    const spies = faces();
    spies.recall.mockReturnValue(gate.promise);
    renderNode(nodeOf({}), spies);

    fireEvent.click(screen.getByLabelText("编辑"));
    const confirm = screen.getByText("撤回并编辑") as HTMLButtonElement;
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(confirm.disabled).toBe(true);
    });
    expect(confirm.getAttribute("aria-busy")).toBe("true");

    fireEvent.click(confirm);
    gate.resolve(true);
    await waitFor(() => {
      expect(spies.recall).toHaveBeenCalledTimes(1);
    });
  });

  test("有 turn/start 的闭合轮：确认后把全部文本块与该轮起点交给 recall", async () => {
    const spies = faces();
    renderNode(nodeOf({}), spies);

    fireEvent.click(screen.getByLabelText("编辑"));
    expect(spies.recall).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("撤回并编辑"));
    expect(spies.recall).toHaveBeenCalledTimes(1);
    // 确认后弹窗保持到动作结束（在途不可重复触发），所以数动作行之前先等它收掉。
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(spies.recall.mock.calls[0]).toEqual([["hello"], 3]);
    expect(spies.retry).not.toHaveBeenCalled();
    // 分叉**不在这条动作行**：它属于回合末尾（上游 `TurnTailNodeView` 的 `onBranch`）。
    // 这一行只有三个按钮：上游内置的「复制」+ 编辑 + 重试——多一个就是又把它塞回来了。
    expect(screen.getAllByRole("button")).toHaveLength(3);
  });

  test("无文本块（只有图片）的消息没有编辑入口，但重试还在", () => {
    const spies = faces();
    renderNode(nodeOf({ content: [{ type: "image", attachment: { id: "a" } }] }), spies);
    expect(screen.queryByLabelText("编辑")).toBeNull();
    expect(screen.getByLabelText("重试此回合")).not.toBeNull();
  });

  // 判据：没有 turn/start 的轮（`location` 缺 `start`）不该有两个动作入口 —— 锚点都算不出来。
  test("该轮没有 turn/start 时，重试与编辑都不在 DOM 里", () => {
    const spies = faces();
    renderNode(nodeOf({ location: turnOf({ status: "closed" }) }), spies);
    expect(screen.queryByLabelText("编辑")).toBeNull();
    expect(screen.queryByLabelText("重试此回合")).toBeNull();
  });

  test("轮外消息（location 无轮次归属）同样没有动作入口", () => {
    const spies = faces();
    renderNode(nodeOf({ location: { kind: "session" } }), spies);
    expect(screen.queryByLabelText("编辑")).toBeNull();
    expect(screen.queryByLabelText("重试此回合")).toBeNull();
  });

  test("重试只对已闭合轮次开放，并把该轮起点与这条消息的内容交上去", () => {
    const closed = faces();
    renderNode(nodeOf({}), closed);
    fireEvent.click(screen.getByLabelText("重试此回合"));
    fireEvent.click(screen.getByText("确认重试"));
    expect(closed.retry.mock.calls[0]).toEqual([3, [{ type: "text", text: "hello" }]]);

    cleanup();
    const open = faces();
    renderNode(nodeOf({ location: turnOf({ status: "open", startSeq: 3 }) }), open);
    expect(screen.queryByLabelText("重试此回合")).toBeNull();
  });

  test("撤回回填带上该消息的全部文本块", () => {
    const spies = faces();
    renderNode(
      nodeOf({
        content: [
          { type: "text", text: "第一块" },
          { type: "text", text: "第二块" },
        ],
      }),
      spies,
    );
    fireEvent.click(screen.getByLabelText("编辑"));
    fireEvent.click(screen.getByText("撤回并编辑"));
    expect(spies.recall.mock.calls[0]?.[0]).toEqual(["第一块", "第二块"]);
  });
});
