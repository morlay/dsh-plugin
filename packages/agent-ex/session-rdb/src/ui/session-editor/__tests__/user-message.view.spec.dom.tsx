// 入口门控：撤回要「该轮有 turn/start + 有文本块」，重试要「该轮闭合 + 有 turn/start」。
// 两个入口都先弹确认，再把动作与它的锚点（该轮 turn/start 的 seq）交给注入的动作面。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionSeq } from "@morlay/dsh-session/contract";
import type { ChatNodeViewProps } from "@morlay/dsh-conversation/contract";
import type { InjectFace } from "@morlay/zephyr-ui";
import type { SessionEditorFace } from "../session-editor.face.ts";

/** 这一行渲染面的 props（与组件自己的声明同源：`user-message.view.tsx` 的 `Props`）。 */
type Props = ChatNodeViewProps<"user" | "steering"> & InjectFace<SessionEditorFace>;
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { vi, type Mock } from "vitest";
import { UserMessageNodeView } from "../user-message.view.tsx";
import { zh } from "../locales.ts";

// 动作行的两个按钮是我们的 `IconButton`：它自己那份 CSS 要跟上上游 `.action` 的几何与色阶。
// 判据读两个文件比**声明**（值），不比 class 名、也不比 `getComputedStyle`（happy-dom 里恒为空）。
const OURS_CSS_PATH = join(
  import.meta.dirname,
  "../../../../../../zephyr/zephyr-ui/src/client/controls/IconButton.module.css",
);
const UPSTREAM_CSS_PATH = join(
  import.meta.dirname,
  "../../../../../../../vendor/deepseek-harness/packages/client/ui-chat/src/client/chat/MessageIconActions.module.css",
);

// 三个要被对齐的规则：按钮本身、里面的 svg、hover 那一档。行首锚定，`.actions` 不会被当成 `.action`。
type RulePair = { ours: RegExp; upstream: RegExp };

const BUTTON_RULE: RulePair = {
  ours: /^\s*\.iconButton\s*\{([^}]*)\}/m,
  upstream: /^\s*\.action\s*\{([^}]*)\}/m,
};
const GLYPH_RULE: RulePair = {
  ours: /^\s*\.iconButton svg\s*\{([^}]*)\}/m,
  upstream: /^\s*\.action svg\s*\{([^}]*)\}/m,
};
// hover 那两档在媒体查询里（缩进），所以行首允许空白。
const HOVER_RULE: RulePair = {
  ours: /^\s*\.iconButton:hover[^{]*\{([^}]*)\}/m,
  upstream: /^\s*\.action:hover\s*\{([^}]*)\}/m,
};

/** 取一条规则的声明块正文；规则不存在就是 `undefined`（缺规则与缺声明一样红）。 */
function bodyOf(css: string, rule: RegExp): string | undefined {
  return rule.exec(css)?.[1];
}

/** 从一个声明块里取某条声明的值。 */
function declOf(body: string | undefined, prop: string): string | undefined {
  for (const declaration of (body ?? "").split(";")) {
    const at = declaration.indexOf(":");
    if (at !== -1 && declaration.slice(0, at).trim() === prop)
      return declaration.slice(at + 1).trim();
  }
  return undefined;
}

/** 断言我们那份 CSS 的某条声明等于上游的：上游先要有这一条，否则判据本身失效。 */
function expectSameDecl(
  css: { ours: string; upstream: string },
  rule: RulePair,
  prop: string,
): void {
  const theirs = declOf(bodyOf(css.upstream, rule.upstream), prop);
  expect(theirs, `上游 .action 里没有 ${prop}，判据失效`).toBeDefined();
  expect(declOf(bodyOf(css.ours, rule.ours), prop), `IconButton 缺 ${prop}`).toBe(theirs);
}

// 翻译座：这一行渲染面只读 `chat` 字典里的几格（`t`），假实现按同一个签名给（不是断言成别的形状）。
const t: ChatNodeViewProps["t"] = (key) => key;

// 动作行文案来自本包字典（`locales.ts`）：这里给真字典，断言才落得住。
function editorT(key: keyof typeof zh, params?: Record<string, unknown>): string {
  const template = zh[key];
  if (params === undefined) return template;
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replace("{" + name + "}", String(value)),
    template,
  );
}

/** 这一行渲染面的 Node（`ChatNode<"user">`，从 props 面取，不另抄一份形状）。 */
type UserNode = Props["node"];

/** `location` 联合里 turn 那一支的 `turn`（`TurnLocation`）：从 props 面派生，不另抄形状。 */
type TurnLocationOf = Extract<UserNode["location"], { kind: "turn" }>["turn"];

// 一轮的位置事实：`start` 是该轮 `turn/start` 那条事件（锚点从它来），`status` 决定能不能重试。
// `data` 是本轮业务值的读口：这一行不读业务值，给一份「读什么都是空」的实现即可。
const emptyTurnData: TurnLocationOf["data"] = {
  get: () => undefined,
  source: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
};

/** 附件 id 的类型（品牌只在编译期，从内容块派生出它，不另引上游包）。 */
type AttachmentIdOf = Extract<UserNode["data"]["content"][number], { type: "image" }>["attachment"]["attachmentId"];

/**
 * 判据：值能当附件 id 用（品牌只在编译期：运行期能查的就是「是非空字符串」）。
 * @param value - 候选值。
 * @returns 能不能当 `AttachmentIdOf` 用。
 */
function isAttachmentId(value: unknown): value is AttachmentIdOf {
  return typeof value === "string" && value !== "";
}

/**
 * 把裸字符串铸成附件 id（与 fixtures 里铸消息 id 同一步：品牌只在编译期）。
 * @param value - 裸字符串。
 * @returns 同一个字符串（按附件 id 看）。
 * @throws 它不是非空字符串。
 */
function attachmentIdOf(value: string): AttachmentIdOf {
  if (!isAttachmentId(value)) throw new TypeError("[spec] 附件 id 必须是非空字符串");
  return value;
}

// 只有图片、没有文本块的消息（编辑入口该消失：没有可回填的草稿）。
const imageBlock: UserNode["data"]["content"][number] = {
  type: "image",
  attachment: {
    attachmentId: attachmentIdOf("a"),
    mediaType: "image/png",
    bytes: 1,
    width: 1,
    height: 1,
  },
};

function turnOf(options: { status: "open" | "closed"; startSeq?: number }): UserNode["location"] {
  return {
    kind: "turn",
    turn: {
      turn: 1,
      status: options.status,
      start:
        options.startSeq === undefined
          ? undefined
          : { type: "turn/start", seq: SessionSeq(options.startSeq), time: 0, data: { turn: 1 } },
      end: undefined,
      steps: [],
      data: emptyTurnData,
    },
  };
}

function nodeOf(options: {
  content?: UserNode["data"]["content"];
  location?: UserNode["location"];
  anchorSeq?: number;
}): UserNode {
  const seq = options.anchorSeq ?? 4;
  return {
    key: "user:4",
    kind: "user",
    id: "user-1",
    target: "chat",
    anchorSeq: seq,
    visibility: "visible",
    location: options.location ?? turnOf({ status: "closed", startSeq: 3 }),
    data: {
      kind: "user",
      seq: SessionSeq(seq),
      time: 4,
      content: options.content ?? [{ type: "text", text: "hello" }],
      source: { kind: "user" },
    },
  };
}

// 两个动作的替身：签名照 `SessionEditorFace` 上那两个（`vi.fn` 不写类型参数时推不出方法面）。
interface Spies {
  recall: Mock<SessionEditorFace["recall"]>;
  retry: Mock<SessionEditorFace["retry"]>;
}

function faces(): Spies {
  return {
    recall: vi.fn<SessionEditorFace["recall"]>(async () => true),
    retry: vi.fn<SessionEditorFace["retry"]>(async () => true),
  };
}

function renderNode(node: Props["node"], spies: Spies): void {
  // 组件自己的 props 面就是它读的那几格（见 `user-message.view.tsx` 的 `Props`），
  // 所以直接按组件渲染，不再把组件当任意函数断言成别的形状。
  const View = UserMessageNodeView;
  render(
    <View
      node={node}
      renderFactorySlot={() => <span data-testid="user-content" />}
      loadImage={async () => "blob:test"}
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
    const confirm = screen.getByText("撤回并编辑");
    if (!(confirm instanceof HTMLButtonElement)) throw new TypeError("确认按钮不是 <button>");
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

  // 「对齐」的判据是**两份 CSS 里那几条声明相等**：编辑 / 重试是我们的 `IconButton`，它的几何与色阶
  // 照上游 `.action` 写在自己那份 CSS 里。这比「同一个 class 名」更本质，也允许「两份实现、同一结果」。
  test("动作行：IconButton 的几何与色阶逐条等于上游 .action", async () => {
    const css = {
      ours: await readFile(OURS_CSS_PATH, "utf8"),
      upstream: await readFile(UPSTREAM_CSS_PATH, "utf8"),
    };
    for (const prop of ["width", "height", "padding", "color"]) {
      expectSameDecl(css, BUTTON_RULE, prop);
    }
    for (const prop of ["width", "height"]) expectSameDecl(css, GLYPH_RULE, prop);
    // hover 是**两级跳变**：底色一档、文字色再一档（只有底色的话看起来还是"没反应"）。
    for (const prop of ["background", "color"]) expectSameDecl(css, HOVER_RULE, prop);
  });

  test("不再 import 上游的 CSS module：对齐的成本落在我们自己的 IconButton 上", async () => {
    const source = await readFile(join(import.meta.dirname, "../user-message-actions.tsx"), "utf8");
    expect(source).not.toMatch(/MessageIconActions\.module\.css/);
  });

  test("无文本块（只有图片）的消息没有编辑入口，但重试还在", () => {
    const spies = faces();
    renderNode(nodeOf({ content: [imageBlock] }), spies);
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
