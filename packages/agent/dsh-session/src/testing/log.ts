// 会话域的**造数据 fixtures**：一份会话日志的几种常见形状（下游域的 spec 从这里取，别各抄一份）。
//
// 两份「一个闭合回合」是有意并存的，它们的事件顺序相反，各自被不同的断言钉住：
// - `oneTurnLog()`：user/message 在 step/start **之前**（落盘契约与 rdb 系的顺序断言用它）；
// - `oneTurnLogStepFirst()`：`turnLog(0, 1)` 派生，step/start 在 user/message **之前**
//   （端点那一侧用 seq 2 = user/message 定位一条用户消息）。
// 合并任一份都会动到既有断言，所以是两个名字，不要合并。
// 上游 0.2.3 去掉了 `@deepseek-ai/dsh-llm/brand` 子路径导出。消息 id 的类型从会话事件自己派生：
// 上游 llm 的 `/host` 面已经有唯一 owner（`@morlay/dsh-agent`），fixtures 不再为这个名字引它。
// 品牌是纯编译期标记（上游 `brandString` 的实现就是 `value as T`）。
import { SESSION_FORMAT_VERSION, Session, SessionId, SessionSeq } from "@deepseek-ai/dsh-session";
import type {
  SessionEvent,
  SessionEventMap,
  SessionEventType,
  SessionHeader,
  SurfaceEventType,
  SurfaceIntent,
} from "@deepseek-ai/dsh-session";

/** 消息 id 的类型（品牌只在编译期；从 `user/message` 事件的数据面派生，不另引上游包）。 */
type MessageId = SessionEvent<"user/message">["data"]["id"];

/**
 * 判据：值能当消息 id 用（品牌只在编译期：运行期能查的就是「是非空字符串」）。
 * @param value - 候选值。
 * @returns 能不能当 `MessageId` 用。
 */
function isMessageId(value: unknown): value is MessageId {
  return typeof value === "string" && value !== "";
}

/**
 * 把一个裸字符串铸成消息 id（与上游 `brandString` 同一步：品牌只在编译期）。
 * @param id - 裸字符串。
 * @returns 同一个字符串（按 `MessageId` 看）。
 * @throws 它不是非空字符串。
 */
function messageIdOf(id: string): MessageId {
  if (!isMessageId(id)) throw new TypeError("[session/testing] 消息 id 必须是非空字符串");
  return id;
}

/**
 * 造一份会话 header。
 * @param id - 会话 id（裸字符串，这里铸成品牌）。
 * @param cwd - 工作目录；省略时不带 `cwd` 字段。
 * @returns 一份当前格式版本的 header。
 */
export function meta(id: string, cwd?: string): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id: SessionId(id),
    createdAt: 1000,
    isSeeded: false,
    ...(cwd === undefined ? {} : { cwd }),
  };
}

/**
 * 一条用户消息事件。
 * @param seq - 事件序号。
 * @param id - 消息 id。
 * @param text - 唯一的文本块内容。
 * @param time - 事件时间（默认与 seq 相同）。
 * @returns `user/message` 事件（带 `surfaceOp: "append"`）。
 */
export function userMessage(
  seq: number,
  id: string,
  text: string,
  time = seq,
): SessionEvent<"user/message"> {
  return {
    type: "user/message",
    seq: SessionSeq(seq),
    time,
    data: {
      id: messageIdOf(id),
      role: "user",
      content: [{ type: "text", text }],
      source: { kind: "user" },
    },
    surfaceOp: "append",
  };
}

/**
 * 一条助手消息事件。
 * @param seq - 事件序号。
 * @param turn - 所属回合。
 * @param step - 所属步骤。
 * @param id - 消息 id。
 * @param text - 唯一的文本块内容。
 * @param time - 事件时间（默认与 seq 相同）。
 * @returns `assistant/message` 事件（带 `surfaceOp: "append"`）。
 */
export function assistantMessage(
  seq: number,
  turn: number,
  step: number,
  id: string,
  text: string,
  time = seq,
): SessionEvent {
  return {
    type: "assistant/message",
    seq: SessionSeq(seq),
    time,
    data: {
      turn,
      step,
      message: {
        id: messageIdOf(id),
        role: "assistant",
        content: [{ type: "text", text }],
        source: { kind: "model", provider: "mock", model: "mock" },
      },
      stream: [],
    },
    surfaceOp: "append",
  };
}

/**
 * 一个闭环回合的**生产形状**：用户输入先进 inbox，回合开始才被领取。
 *
 * `agent/inbox/spliced`（入队）→ `turn/start` → `agent/inbox/spliced`（领取）→ `step/start` →
 * `user/message` → `assistant/message` → `step/end` → `turn/end`，共 8 条。
 *
 * 顺序是**上游 agent 环的事实**，不是风格：`followup` 先落入队事件再唤醒驱动
 * （`packages/core/agent-loop/src/agent.ts` 的 `send`），而领取发生在 `turnStart` **之后**的
 * `preStep`（同文件 `turn` 里先 `turn/start` 再 `preStep` → `inbox.claim`）。所以「入队事件的
 * 下一条就是 turn/start」且「领取事件在 turn/start 之后」——任何按 `turn/start - 1` 切前缀的派生
 * 都会**只继承入队、不继承领取**（inbox 投影是日志的折叠，于是子会话凭空多出一条待发输入）。
 * `turnLog` 不含这两条 splice，判不了这件事，这也是这个夹具存在的理由。
 * @param base - 起始序号（占 8 格）。
 * @param turn - 回合号。
 * @param text - 这一回合的用户输入（唯一文本块）。
 * @returns 事件列表。
 */
export function inboxTurnLog(
  base: number,
  turn: number,
  text = `turn ${turn} input`,
): SessionEvent[] {
  const id = `t${turn}-u1`;
  const message = userMessage(0, id, text).data;
  return [
    eventOf("agent/inbox/spliced", base, { target: "next-turn", start: 0, inserted: [message] }),
    eventOf("turn/start", base + 1, { turn }),
    eventOf("agent/inbox/spliced", base + 2, {
      target: "next-turn",
      start: 0,
      removedCount: 1,
      inserted: [],
    }),
    eventOf("step/start", base + 3, { turn, step: 1 }),
    userMessage(base + 4, id, text),
    assistantMessage(base + 5, turn, 1, `${id}-a`, `answer to ${text}`),
    eventOf("step/end", base + 6, { turn, step: 1 }),
    eventOf("turn/end", base + 7, { turn, reason: { kind: "completed" } }),
  ];
}

/**
 * 一个完整回合：turn/start → step/start → user/message → assistant/message → step/end → turn/end。
 * @param base - 起始序号。
 * @param turn - 回合号。
 * @param options - `closed` 决定要不要收尾的 turn/end；`users` 是这一步里的用户输入。
 * @returns 事件列表。
 */
export function turnLog(
  base: number,
  turn: number,
  options: { closed?: boolean; users?: readonly { id: string; text: string }[] } = {},
): SessionEvent[] {
  const { closed = true } = options;
  const users = options.users ?? [{ id: `t${turn}-u1`, text: `turn ${turn} input` }];
  const events: SessionEvent[] = [
    {
      type: "turn/start",
      seq: SessionSeq(base),
      time: base,
      data: { turn },
    },
  ];
  let seq = base + 1;
  let step = 1;
  for (const user of users) {
    events.push({
      type: "step/start",
      seq: SessionSeq(seq++),
      time: base,
      data: { turn, step },
    });
    events.push(userMessage(seq++, user.id, user.text, base));
    events.push(
      assistantMessage(seq++, turn, step, `${user.id}-a`, `answer to ${user.text}`, base),
    );
    events.push({
      type: "step/end",
      seq: SessionSeq(seq++),
      time: base,
      data: { turn, step },
    });
    step += 1;
  }
  if (closed) {
    events.push({
      type: "turn/end",
      seq: SessionSeq(seq++),
      time: base,
      data: { turn, reason: { kind: "completed" } },
    });
  }
  return events;
}

/**
 * 一个闭合回合，**user/message 在 step/start 之前**（手写六条，契约套件的形状）。
 * @returns 六条事件（seq 0..5）。
 */
export function oneTurnLog(): SessionEvent[] {
  return [
    { type: "turn/start", seq: SessionSeq(0), time: 1, data: { turn: 1 } },
    {
      type: "user/message",
      seq: SessionSeq(1),
      time: 2,
      data: {
        id: messageIdOf("one-turn-user"),
        role: "user",
        content: [{ type: "text", text: "hi" }],
        source: { kind: "user" },
      },
      surfaceOp: "append",
    },
    { type: "step/start", seq: SessionSeq(2), time: 3, data: { turn: 1, step: 1 } },
    {
      type: "assistant/message",
      seq: SessionSeq(3),
      time: 4,
      data: {
        turn: 1,
        step: 1,
        message: {
          id: messageIdOf("one-turn-assistant"),
          role: "assistant",
          content: [{ type: "text", text: "hello" }],
          source: {
            kind: "model",
            provider: "mock",
            model: "mock",
          },
        },
        stream: [
          { type: "chunk", time: 3, chunk: { type: "block-start", index: 0, blockType: "text" } },
          { type: "text-chunks", time0: 3, index: 0, dt: [], texts: ["hello"] },
          {
            type: "chunk",
            time: 4,
            chunk: { type: "block-end", index: 0, block: { type: "text", text: "hello" } },
          },
          { type: "chunk", time: 4, chunk: { type: "finish", reason: { kind: "stop" } } },
        ],
      },
      surfaceOp: "append",
    },
    { type: "step/end", seq: SessionSeq(4), time: 5, data: { turn: 1, step: 1 } },
    {
      type: "turn/end",
      seq: SessionSeq(5),
      time: 6,
      data: { turn: 1, reason: { kind: "completed" } },
    },
  ];
}

/**
 * 一个闭合回合，**step/start 在 user/message 之前**（`turnLog(0, 1)` 的形状）。
 * @returns 六条事件（seq 0..5）。
 */
export function oneTurnLogStepFirst(): SessionEvent[] {
  return turnLog(0, 1);
}

/**
 * 第二个闭合回合，只有起止两条（收尾用的最小形状）。
 * @param startSeq - 起始序号（默认 6，接在 `oneTurnLog` 之后）。
 * @returns 两条事件。
 */
export function secondTurn(startSeq = 6): SessionEvent[] {
  return [
    { type: "turn/start", seq: SessionSeq(startSeq), time: 9, data: { turn: 2 } },
    {
      type: "turn/end",
      seq: SessionSeq(startSeq + 1),
      time: 10,
      data: { turn: 2, reason: { kind: "completed" } },
    },
  ];
}

/**
 * 一条标题事件（`session/title`）：标题服务的**日志面**（`f_title` 列只从它折）。
 *
 * 字段按上游契约给全：`messageSeqs` 是铸过品牌的序号、`source` 是**联合字面量**（`fallback` 自动兜底 /
 * `user` 显式改名）。手写 `{ title, messageSeqs: [], source: "auto" }` 那种裸字符串不是契约里的形状。
 * @param seq - 事件序号（也用作 `time`）。
 * @param title - 标题文本。
 * @param options - `messageSeqs`：用来生成标题的用户消息序号；`source`：来源（默认 `fallback`）。
 * @returns `session/title` 事件。
 */
export function titleEvent(
  seq: number,
  title: string,
  options: { readonly messageSeqs?: readonly number[]; readonly source?: "fallback" | "user" } = {},
): SessionEvent {
  return {
    type: "session/title",
    seq: SessionSeq(seq),
    time: seq,
    data: {
      title,
      messageSeqs: (options.messageSeqs ?? []).map((item) => SessionSeq(item)),
      source: { kind: options.source ?? "fallback" },
    },
  };
}
/**
 * 一条 `request/header` 事件：请求头快照（log-only，不参与表面）。
 *
 * `reason` 是**必填**的联合字面量（`initial` / `resume` / `change` / `series`）——手写的夹具常把它漏掉，
 * 那是缺字段，不是「可以不填」。
 * @param seq - 事件序号（也用作 `time`）。
 * @param options - 路由（默认 mock）与追加原因（默认 `initial`）。
 * @returns `request/header` 事件。
 */
export function headerEvent(
  seq: number,
  options: {
    readonly provider?: string;
    readonly model?: string;
    readonly reason?: "initial" | "resume" | "change" | "series";
  } = {},
): SessionEvent {
  return {
    type: "request/header",
    seq: SessionSeq(seq),
    time: seq,
    data: {
      header: { config: { provider: options.provider ?? "mock", model: options.model ?? "mock" } },
      reason: options.reason ?? "initial",
    },
  };
}
/**
 * 装一条**非表面**事件（`turn/start` / `turn/end` / `step/start` / `step/end` 这类只带 `data` 的）。
 *
 * `type` 与 `data` 在这里是**配对**的泛型（`K` ↔ `SessionEventMap[K]`），所以不需要为「字面量被推成 `string`」
 * 或者「`seq` 是裸数字」再补断言——返回面留着具体的 `K`，交给调用处的 `SessionEvent[]` 上下文去校验。
 * 表面事件（`user/message` 等）不走这里：它们还要 `surfaceOp`，用 `userMessage` / `assistantMessage` 那些工厂。
 * @param type - 事件类型（字面量，收窄到非表面类型）。
 * @param seq - 事件序号（也用作 `time`）。
 * @param data - 该类型的数据。
 * @returns 事件对象（`type` 与 `data` 配好对）。
 */
export function eventOf<K extends Exclude<SessionEventType, SurfaceEventType>>(
  type: K,
  seq: number,
  data: SessionEventMap[K],
) {
  return { type, seq: SessionSeq(seq), time: seq, data };
}
/**
 * 判据：这条事件带 surface 操作（`surfaceOp` 是这一支事件真正的判别位）。
 * @param event - 要追加的事件。
 * @returns 能不能当 `SessionEvent<SurfaceEventType>` 用。
 */
function isSurfaceEvent(event: SessionEvent): event is SessionEvent<SurfaceEventType> {
  return event.surfaceOp !== undefined;
}
/**
 * 往一份**活会话**里追加一批事件（保留 `surfaceOp` 与来源序号）。
 * @param session - 目标会话。
 * @param events - 要追加的事件。
 */
export function appendLog(session: Session, events: readonly SessionEvent[]): void {
  for (const e of events) {
    if (isSurfaceEvent(e)) {
      const intent: SurfaceIntent = {
        surfaceOp: e.surfaceOp,
        ...(e.sourceEventSeqs !== undefined ? { sourceEventSeqs: e.sourceEventSeqs } : {}),
      };
      session.append(e.type, e.data, intent);
    } else {
      session.append(e.type, e.data);
    }
  }
}

/**
 * 两个闭合回合（`turnLog` 的形状，12 条事件）。
 * @returns 事件列表。
 */
export function twoTurnLog(): SessionEvent[] {
  return [...turnLog(0, 1), ...turnLog(6, 2, { users: [{ id: "t2-u1", text: "second turn" }] })];
}