// `commands` 组的 wire 值 → 契约形状：客户端形态**唯一的解码点**。
//
// 为什么要有这一层：`RemoteTransport.invoke` 的返回面是 `unknown`（载荷编解码归载具），而契约声明的是
// `CommandListValue` / `CommandExecuteValue`——两者之间不做 `as`，按字段判过再交出去（判不过就抛，
// 让形状漂移在调用点炸，而不是在消费方拿着 `undefined` 继续跑）。
//
// 品牌（`definitionId` / `commandId` / `sourceEventSeq`）走上游自己的铸造函数，不另写 `as`。
import { CommandDefinitionId } from "@deepseek-ai/dsh-commands";
import type { CommandInputDescriptor, CommandResult } from "@deepseek-ai/dsh-commands/types";
import { SessionSeq } from "@morlay/dsh-session/contract";
import { type CommandExecuteValue } from "@morlay/dsh-command/endpoint";
// 品牌铸造直连上游 `brand.ts` 子路径（只 type import `Branded`、运行期恒等，前端安全）。
import { CommandId } from "@deepseek-ai/dsh-commands/src/brand.ts";
import type { CommandEntry } from "@morlay/dsh-command/contract";

/**
 * 判一张普通表（非 `null`、非数组）。
 * @param value - 待判的值。
 * @returns 是不是「字符串键 → 值」的表。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 读一个字段（判过存在才取）。
 * @param value - 待读的表。
 * @param key - 字段名。
 * @returns 字段值；没有就是 `undefined`。
 */
function fieldOf(value: unknown, key: string): unknown {
  if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
  return Reflect.get(value, key);
}

/**
 * `commands/list` 的 wire 值 → 目录。
 * @param value - 宿主回的原样值。
 * @returns 目录（未知会话时是空数组）。
 * @throws 不是数组、或有条目形状不对时。
 */
export function commandListOf(value: unknown): readonly CommandEntry[] {
  if (!Array.isArray(value)) throw new Error("commands/list 的返回值不是数组");
  return value.map((entry: unknown, index) => commandEntryWireOf(entry, index));
}

/**
 * 一条命令条目。
 * @param value - 数组里的一项。
 * @param index - 它在数组里的位置（报错用）。
 * @returns 契约形状的条目。
 */
function commandEntryWireOf(value: unknown, index: number): CommandEntry {
  const name = fieldOf(value, "name");
  const description = fieldOf(value, "description");
  if (typeof name !== "string" || typeof description !== "string") {
    throw new Error(`commands/list 第 ${String(index)} 项缺 name / description`);
  }
  const definitionId = fieldOf(value, "definitionId");
  const input = fieldOf(value, "input");
  return {
    name,
    description,
    ...(typeof definitionId === "string"
      ? { definitionId: CommandDefinitionId(definitionId) }
      : {}),
    ...(input === undefined ? {} : { input: commandInputOf(input, index) }),
  };
}

/**
 * 一条命令的输入提示（`hint` 必有，`attachments` 可选）。
 * @param value - 条目上的 `input`。
 * @param index - 条目位置（报错用）。
 * @returns 契约形状的输入提示。
 */
function commandInputOf(value: unknown, index: number): CommandInputDescriptor {
  const hint = fieldOf(value, "hint");
  const attachments = fieldOf(value, "attachments");
  if (typeof hint !== "string") throw new Error(`commands/list 第 ${String(index)} 项的 input 缺 hint`);
  return {
    hint,
    ...(typeof attachments === "boolean" ? { attachments } : {}),
  };
}

/**
 * `commands/execute` 的 wire 值 → 执行结果。
 * @param value - 宿主回的原样值。
 * @returns 契约形状的结果。
 * @throws 形状不对时（没有配对 id 或结果不是判别式联合的一支）。
 */
export function commandExecuteOf(value: unknown): CommandExecuteValue {
  const commandId = fieldOf(value, "commandId");
  const result = fieldOf(value, "result");
  if (typeof commandId !== "string") {
    throw new Error("commands/execute 的返回值缺 commandId（生命周期配对 id）");
  }
  return { commandId: CommandId(commandId), result: commandResultOf(result) };
}

/**
 * 一条命令结果（`success` / `error` 两支的判别式联合）。
 * @param value - 结果字段。
 * @returns 契约形状的结果。
 */
function commandResultOf(value: unknown): CommandResult {
  const kind = fieldOf(value, "kind");
  const text = fieldOf(value, "text");
  const sourceEventSeq = fieldOf(value, "sourceEventSeq");
  if (kind === "error") {
    if (typeof text !== "string") throw new Error("commands/execute 的 error 结果缺 text");
    return { kind: "error", text };
  }
  if (kind !== "success") {
    throw new Error(`commands/execute 的结果 kind 不是 success / error：${String(kind)}`);
  }
  return {
    kind: "success",
    ...(typeof text === "string" ? { text } : {}),
    ...(typeof sourceEventSeq === "number"
      ? { sourceEventSeq: SessionSeq(sourceEventSeq) }
      : {}),
  };
}
