// `commands/list` 的条目映射：上游 descriptor → 我们给浏览器的形状。
//
// 为什么值得单独钉：客户端的 `/` 面板按 **`definitionId`** 认内置命令
// （`ui-commands` 的 `builtinCommandName`：`Object.keys(BUILTINS).find(n => d.definitionId === BUILTINS[n])`），
// 认出来才有 `builtinRowFace` 的本地化 label / description / icon。少这个字段不会报错，
// 只是面板上那几行退回宿主给的英文说明、也没有图标。
import { CommandDefinitionId } from "@deepseek-ai/dsh-commands";
import type { CommandDescriptor, CommandInputDescriptor } from "@deepseek-ai/dsh-commands/types";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { commandEntryOf } from "../server/command-entry-of.ts";

/**
 * 一条 upstream descriptor（`definitionId` 是品牌类型，铸造走上游自己的工厂）。
 * @param input - 本用例要给的字段。
 * @returns 上游要的 descriptor。
 */
function descriptorOf(input: {
  readonly name: string;
  readonly description: string;
  readonly definitionId?: string;
  readonly input?: CommandInputDescriptor;
}): CommandDescriptor {
  return {
    name: input.name,
    description: input.description,
    ...(input.definitionId === undefined
      ? {}
      : { definitionId: CommandDefinitionId(input.definitionId) }),
    ...(input.input === undefined ? {} : { input: input.input }),
  };
}

describe("命令条目的对外形状", () => {
  test("`definitionId` 原样带上（`/` 面板靠它认内置命令）", () => {
    const entry = commandEntryOf(
      descriptorOf({
        name: "compact",
        definitionId: "@deepseek-ai/dsh-command-compact",
        description: "Compact older conversation history",
      }),
    );
    expect(entry).toMatchObject({
      name: "compact",
      definitionId: "@deepseek-ai/dsh-command-compact",
      description: "Compact older conversation history",
    });
  });

  test("没有 `definitionId` 时不写这个键（`exactOptionalPropertyTypes` 下 `undefined` 不是缺省）", () => {
    const entry = commandEntryOf(descriptorOf({ name: "custom", description: "自定义" }));
    expect(Object.hasOwn(entry, "definitionId")).toBe(false);
    expect(Object.hasOwn(entry, "input")).toBe(false);
  });

  test("有输入提示时带上 `input`", () => {
    const entry = commandEntryOf(
      descriptorOf({
        name: "permission",
        description: "Switch the permission preset",
        input: { hint: "<preset>" },
      }),
    );
    expect(entry.input).toEqual({ hint: "<preset>" });
  });
});
