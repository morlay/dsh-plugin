// 全链路用例的渲染面：把**真组件**挂到 happy-dom 上，节点由库里的日志推出。
//
// 不手搓节点形状：`nodeOf` 从真 `user/message` 事件与它所在回合推出 `ChatNodeView` 要的那几个字段，
// 于是「DOM 上看到的那条消息」就是库里的那一条。
import { render } from "@testing-library/react";
import type { ChatNodeViewProps } from "@morlay/dsh-conversation/contract";
import type { SessionEvent } from "@morlay/dsh-session/contract";
import { UserMessageNodeView } from "../../ui/session-editor/user-message.view.tsx";
import type { SessionEditorFace } from "../../ui/session-editor/session-editor.face.ts";

/** 聊天行自己的文案座（上游 `chat` 字典）：本用例不断言它的内容。 */
const t: ChatNodeViewProps["t"] = (key) => key;

/** 一条消息节点：就是注册面给的那份 keyed 形状（`conversation.chat.node` 的 `user`）。 */
export type MessageNode = ChatNodeViewProps<"user">["node"];

/** `location` 联合里 turn 那一支的 `turn`（`TurnLocation`）：从节点面派生，不另抄形状。 */
type TurnLocationOf = Extract<MessageNode["location"], { kind: "turn" }>["turn"];

/**
 * 本轮业务值的读口：这一行不读业务值，给一份「读什么都是空」的实现。
 *
 * 是**实现**而不是断言：接口就这两格，空实现本身是合法的值。
 */
const emptyTurnData: TurnLocationOf["data"] = {
  get: () => undefined,
  source: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
};

interface TurnBounds {
  readonly turn: number;
  readonly startSeq: number;
  /** 该轮 turn/start 那条事件本身：节点的动作锚点就是它的 seq。 */
  readonly start: SessionEvent<"turn/start">;
  readonly endSeq?: number;
}

function turnsOf(events: readonly SessionEvent[]): TurnBounds[] {
  const turns: TurnBounds[] = [];
  let open: { turn: number; startSeq: number; start: SessionEvent<"turn/start"> } | undefined;
  for (const event of events) {
    if (event.type === "turn/start") {
      open = { turn: event.data.turn, startSeq: event.seq, start: event };
      continue;
    }
    if (event.type === "turn/end" && open !== undefined && event.data.turn === open.turn) {
      turns.push({ ...open, endSeq: event.seq });
      open = undefined;
    }
  }
  if (open !== undefined) turns.push(open);
  return turns;
}

/**
 * 从真日志里取一条 `user/message`，拼成渲染面要的节点。
 * @param events - 库里的日志（存储坐标）。
 * @param seq - 目标 `user/message` 的 seq。
 * @returns 节点。
 */
export function nodeOf(events: readonly SessionEvent[], seq: number): MessageNode {
  // 按 `seq` 找**且**按类型收窄：收窄之后 `event.data` 就是 `user/message` 的载荷（真类型），
  // 下面几格直接读，不用把它断言成一个手写形状。
  const event = events.find((item) => item.seq === seq);
  if (event === undefined || event.type !== "user/message") {
    throw new Error(`seq ${String(seq)} 不是一条 user/message`);
  }
  const bounds = turnsOf(events).find((turn) =>
    turn.endSeq === undefined ? seq > turn.startSeq : seq > turn.startSeq && seq < turn.endSeq,
  );
  return {
    key: `user:${String(seq)}`,
    kind: "user",
    id: `user:${String(seq)}`,
    target: "chat",
    anchorSeq: seq,
    visibility: "visible",
    location:
      bounds === undefined
        ? { kind: "session" }
        : {
            kind: "turn",
            turn: {
              turn: bounds.turn,
              status: bounds.endSeq === undefined ? "open" : "closed",
              start: bounds.start,
              end: bounds.endSeq === undefined ? undefined : endEventOf(events, bounds.endSeq),
              steps: [],
              data: emptyTurnData,
            },
          },
    // `user/message` 事件的载荷是**消息**（llm 面）；节点要的是「消息 + 它在日志里的位置」，
    // 所以把那两格从事件上补出来——每一格都有真出处，不是断言一个手写形状。
    data: {
      kind: "user",
      seq: event.seq,
      time: event.time,
      content: event.data.content,
      source: event.data.source,
    },
  };
}

/**
 * 一轮的 `turn/end` 那条事件（`TurnLocation.end`）。
 * @param events - 库里的日志。
 * @param seq - 该事件的 seq。
 * @returns 那条事件；没有就是 `undefined`。
 */
function endEventOf(
  events: readonly SessionEvent[],
  seq: number,
): SessionEvent<"turn/end"> | undefined {
  const event = events.find((item) => item.seq === seq);
  return event?.type === "turn/end" ? event : undefined;
}

/**
 * 渲染一条用户消息行，动作面来自真 store。
 * @param options - 节点与动作面。
 * @returns 卸载函数。
 */
export function renderUserMessage(options: {
  readonly node: MessageNode;
  readonly face: SessionEditorFace;
}): { unmount(): void } {
  // 组件自己的 props 面就是它读的那几格（见 `user-message.view.tsx` 的 `Props`），直接渲染即可。
  const view = render(
    <UserMessageNodeView
      node={options.node}
      t={t}
      loadImage={async () => "blob:test"}
      renderFactorySlot={() => <span data-testid="user-content" />}
      recall={options.face.recall}
      retry={options.face.retry}
      editorT={options.face.editorT}
    />,
  );
  return { unmount: () => view.unmount() };
}
