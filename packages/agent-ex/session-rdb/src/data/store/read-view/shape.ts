// 旧代形状归一：消息形状、PTC 改名、自造事件的 ignorable 信封（读与写两个方向共用）。
//
// 只认白名单：其它未知类型保持 fail loud（那是「数据来自更新的 harness」的信号，不能吞掉）。
// 这里的入参是**刚解析出来的可写对象**（整段读的副本），所以归一就地改字段，不另造对象。
import { withEventType } from "@morlay/dsh-session/contract";
import type { SessionEvent, SessionEventType } from "@morlay/dsh-session/contract";
import { recordView } from "../../record.ts";

export function repairAssistantSettlement(events: SessionEvent[]): void {
  for (const event of events) {
    if (event.type !== "assistant/message" && event.type !== "assistant/attempt") continue;
    // `data` 按事件表声明取：没带 `stream` 的旧行补一个空流（结算字段的形状归这里）。
    if (!Array.isArray(event.data.stream)) event.data.stream = [];
  }
}

export function repairRequestHeaders(events: SessionEvent[]): void {
  for (const event of events) {
    if (event.type !== "request/header") continue;
    // 盘上来的 header 是 JSON：字段在不在只能判一次再删（`delete` 只对可选属性成立，记录视图才有）。
    const header = recordView(event.data.header);
    if (header === undefined) continue;
    delete header["system"];
    if (Array.isArray(header["tools"]) && header["tools"].length === 0) delete header["tools"];
    const defaults = recordView(header["adapterDefaults"]);
    if (defaults !== undefined && Object.keys(defaults).length === 0) delete header["adapterDefaults"];
  }
}

const PTC_EVENT_RENAMES: Record<string, SessionEventType> = {
  "tool/code-dispatch-start": "tool/ptc-dispatch-start",
  "tool/code-dispatch": "tool/ptc-dispatch",
};

// 旧代 PTC 插件写的来源是 `{ kind: "plugin", plugin: "tools-code-mode" }`；改名成现在的 `tools-ptc`。
// 盘上来的数据不可信：`agent/inbox/spliced` 的 `inserted` 项可能只有一个 `{ id }`，`source` 整个缺，
// 所以运行时守卫不能省（`typeof undefined` 是 `"undefined"`，走早返回）。
const PTC_LEGACY_PLUGIN = "tools-code-mode";
const PTC_PLUGIN = "tools-ptc";

// 消息的 `source` 就地改名；返回是否真的改过（调用方据此决定要不要重写这条事件）。
function renamePtcSourceOf(message: { source?: unknown }): boolean {
  const source = recordView(message.source);
  if (source === undefined || source["plugin"] !== PTC_LEGACY_PLUGIN) return false;
  const kind = source["kind"];
  message.source = { kind: typeof kind === "string" ? kind : "plugin", plugin: PTC_PLUGIN };
  return true;
}

// 一整列消息一起改名；返回是否改过（有变化才重写事件）。
function renamePtcSources(messages: readonly { source?: unknown }[]): boolean {
  let changed = false;
  for (const message of messages) {
    if (renamePtcSourceOf(message)) changed = true;
  }
  return changed;
}

export function renameLegacyPtcEvents(events: SessionEvent[]): void {
  for (let index = 0; index < events.length; index++) {
    const event = events[index]!;
    const renamedType = PTC_EVENT_RENAMES[event.type];
    if (renamedType !== undefined) {
      events[index] = withEventType(event, renamedType, event.data);
      continue;
    }
    if (event.type === "agent-preset/selected") {
      if (event.data.agentPreset === "code") {
        events[index] = withEventType(event, event.type, { ...event.data, agentPreset: "ptc" });
      }
      continue;
    }
    if (event.type === "user/message") {
      if (renamePtcSourceOf(event.data)) {
        events[index] = withEventType(event, event.type, event.data);
      }
      continue;
    }
    if (event.type === "agent/inbox/spliced") {
      if (renamePtcSources(event.data.inserted)) {
        events[index] = withEventType(event, event.type, event.data);
      }
      continue;
    }
    if (event.type === "session/title-llm-request") {
      if (renamePtcSources(event.data.messages)) {
        events[index] = withEventType(event, event.type, event.data);
      }
    }
  }
}

// 把**旧代（v3 及更早）的消息形状**归一到当前格式（v4）：迁移链（严格）拒绝那些形状时，读路径仍要能把它们
// 读出来——只动字段与标记，不改坐标、不改内容。三件事：`system/message` 的 source 去掉 plugin 形状（v4 只认
// `{ kind: 'system-prompt' }`）、`tool/result` 改成 `role: 'tool'` + 顶层 `toolCallId`、`OWN_EVENT_TYPES` 里的
// 事件补 `ignorable: true` 信封。
// 只认这张白名单：**其它未知类型保持 fail loud**（那是「数据来自更新的 harness」的信号，不能吞掉）。
export function normalizeToCurrentShape(events: SessionEvent[]): void {
  for (const event of events) {
    if (OWN_EVENT_TYPES.has(event.type)) {
      // 自造事件不在事件表里，但每个成员都带 `ignorable` 信封位：直接打标，不需要断言。
      event.ignorable = true;
      continue;
    }
    if (event.type === "system/message") {
      liftSystemMessageSource(event.data.message);
      continue;
    }
    if (event.type === "tool/result") {
      liftToolResultMessage(event.data.message);
    }
  }
}

function liftSystemMessageSource(message: unknown): void {
  const record = recordView(message);
  if (record === undefined) return;
  const source = recordView(record["source"]);
  if (source === undefined) return;
  if (source["kind"] !== "plugin") return;
  record["source"] = { kind: "system-prompt" };
}

function liftToolResultMessage(message: unknown): void {
  const record = recordView(message);
  if (record === undefined) return;
  if (record["role"] === "tool" && typeof record["toolCallId"] === "string") return;
  const source = recordView(record["source"]);
  const block = Array.isArray(record["content"]) ? recordView(record["content"][0]) : undefined;
  if (block === undefined) return;
  const lifted = block["toolCallId"] ?? source?.["callId"];
  if (typeof lifted !== "string") return;
  record["role"] = "tool";
  record["toolCallId"] = lifted;
  record["content"] = Array.isArray(block["content"]) ? block["content"] : [];
  if (typeof block["isError"] === "boolean") record["isError"] = block["isError"];
  record["source"] = { kind: "tool", callId: lifted };
}

// 落库前给**本仓库自造的事件类型**补上 `ignorable: true` 信封：上游持久化校验（`validateStoredEvents`）只放行
// 「已知类型」或「带可忽略信封的未知类型」，不补连写入都会被拒。`Session.append` 没有承载信封的口子，所以这一笔
// 由持久化层补——canonical log 的形状不变，落库的那一份带上信封；`events` 是即将落库的批次（可写）。
export function sealOwnEvents(events: readonly SessionEvent[]): void {
  for (const event of events) {
    if (OWN_EVENT_TYPES.has(event.type)) event.ignorable = true;
  }
}

// 本仓库自造、上游不认识的事件类型：读的时候标 `ignorable: true`，v4 的持久化校验才肯跳过它们
// （`validateStoredEvents` 只放行「已知类型」或「带可忽略信封的未知类型」）。两类都在表里：既有日志里会出现、
// 但本仓库不再产出的 `session-branch/version`，与当前在写的 `session-mode/selected`（上游已知类型表由上游仓库
// 的声明生成，外部插件的事件按构造就在它之外）。
// 新增自造事件类型时**必须**登记到这里，否则读路径 fail loud。**不要**用「所有未知类型」代替（那会掩盖更新
// 版本的未知事件——那种必须拒读）。
export const OWN_EVENT_TYPES: ReadonlySet<string> = new Set([
  "session-branch/version",
  "session-mode/selected",
]);

// 这批事件是否需要按当前形状归一（旧代消息形状，或尚未标 `ignorable` 的自造事件类型）——既有日志里可能有以
// 当前版本号落库的回退视图结果，所以**版本号不可信**，读之前要按内容判一次。
export function needsShapeAdoption(events: readonly SessionEvent[]): boolean {
  for (const event of events) {
    if (OWN_EVENT_TYPES.has(event.type)) return true;
    if (event.type === "system/message") {
      const message = recordView(event.data.message);
      if (message === undefined) continue;
      const source = recordView(message["source"]);
      if (source !== undefined && source["kind"] === "plugin") return true;
      continue;
    }
    if (event.type === "tool/result") {
      const message = event.data.message;
      if (message === undefined) continue;
      const record = recordView(message);
      if (record === undefined || record["role"] !== "tool") return true;
    }
  }
  return false;
}
