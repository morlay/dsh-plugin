// 判别式配置在页面上排成什么行：schema 投影 → 行视图的验收。
//
// `type` 是判别式 union 的标签，切到另一支就换一整套字段。样例配置在
// `../../schema-form/testing/discriminated-config.ts`（原 `session-rdb` 那份的形状）。

import z from "@deepseek-ai/schemastery";
import { describe, expect, test } from "@morlay/zephyr-ui/testing";
import { discriminatedConfig } from "../schema-form/testing/discriminated-config.ts";
import { addableAt, fieldKey } from "../schema-form/controller.ts";
import type { EditorLinesState } from "../schema-form/lines.ts";
import type { DraftFieldState } from "../schema-form/draft.ts";
import { editorLines, type EditorLine } from "../schema-form/lines.ts";
import { zh } from "../schema-form/locales.ts";
import { translateOf } from "../schema-form/testing/translate-stub.ts";
import { projectNode, readPath, walkFields, type FieldNode } from "../schema-form/schema-node.ts";

const t = translateOf(zh);
const resolveText = (text: string | Readonly<Record<string, string>>): string =>
  typeof text === "string" ? text : (text["zh"] ?? "");

/**
 * 判据：值是不是可按 key 读的对象（用例读的都是外部形状）。
 * @param value - 任意值。
 * @returns 是不是对象。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 一行字段的草稿状态（本 spec 只喂值：没有文本草稿、没有非法消息、没有未保存编辑）。
 * @param value - 该路径的值。
 * @returns 草稿状态。
 */
function draftFieldOf(value: unknown): DraftFieldState {
  return { value, text: undefined, invalid: undefined, overridden: false, staged: false };
}

/**
 * 判据：值能不能交给 `new z(...)`（JSON 对象，或现成的 `Schema` 实例——它可调用）。
 * @param value - 样例配置。
 * @returns 能不能当 schema 面。
 */
function isSchemaLike(value: unknown): value is z {
  return isRecord(value) || typeof value === "function";
}

/**
 * 一份可以直接 `new z(...)` 的样例配置。
 * @param schema - 样例配置（JSON 或现成 `Schema`）。
 * @returns 同一个值。
 * @throws 它不是对象也不是 `Schema`。
 */
function schemaJsonOf(schema: unknown): z {
  if (!isSchemaLike(schema)) throw new TypeError("[spec] 样例配置不是对象");
  return schema;
}

// 一段配置排出的行：值按路径喂给字段行，与页面读数同一形状。
function linesOf(schema: unknown, value: unknown): EditorLine[] {
  const root: FieldNode = projectNode(new z(schemaJsonOf(schema)));
  const walked = walkFields(root, value);
  // 可添加项用控制器同一算法：值里没有的声明字段成为这一层的候选。
  const addable = new Map(
    walked.flatMap((item) => {
      const options = addableAt(item.node, item.path, readPath(value, item.path), undefined);
      return options.length === 0 ? [] : [[fieldKey(item.path), options] as const];
    }),
  );
  const state = {
    walked,
    fields: new Map(
      walked.map((item) => [
        fieldKey(item.path),
        draftFieldOf(readPath(value, item.path)),
      ]),
    ),
    texts: new Map(),
    addable,
    invalidAt: new Map(),
  } satisfies EditorLinesState;
  return editorLines(state, { collapsed: () => false, toggle: () => {} }, resolveText, t);
}

// 某条路径上的那一行。
function lineAt(lines: readonly EditorLine[], path: string): EditorLine | undefined {
  return lines.find(
    (line) => line.kind !== "comment" && line.kind !== "close" && line.path.join(".") === path,
  );
}

// 字段行的路径（按页面顺序）。
function fieldPaths(lines: readonly EditorLine[]): string[] {
  return lines.filter((line) => line.kind === "field").map((line) => line.path.join("."));
}

describe("判别式配置排出的行", () => {
  test("判别式配置的 type 是标签：那一行带切换，切到另一支就换一整套字段", () => {
    const sqlite = linesOf(discriminatedConfig, { type: "sqlite", path: "/tmp/a.db" });
    const tag = lineAt(sqlite, "type");

    expect(tag?.kind).toBe("field");
    expect(tag?.kind === "field" ? tag.variants?.choices : undefined).toEqual([
      { label: '"sqlite"', value: "sqlite" },
      { label: '"postgres"', value: "postgres" },
    ]);
    expect(fieldPaths(sqlite)).toContain("path");

    const postgres = linesOf(discriminatedConfig, {
      type: "postgres",
      connectionString: "postgres://x",
    });
    expect(fieldPaths(postgres)).toContain("connectionString");
    expect(fieldPaths(postgres)).not.toContain("path");
  });
});
