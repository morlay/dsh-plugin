import { onTestFinished } from "vitest";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { fieldNode, kindOf, type Node, parseSource, walkAll } from "../ast.ts";
import { buildSchemaIndex, newContext, zodOf, type SchemaIndex } from "../schema.ts";

// ts 2 schema 的规则表：每条规则一个片段，断言产物文本。AST 走真实的 oxc 解析，不手搓节点。

function typeNodeOf(source: string): Node {
  const file = parseSource("fixture.ts", `type X = ${source};`);
  let found: Node | undefined;
  walkAll(file.program, (node) => {
    if (found === undefined && kindOf(node) === "TSTypeAliasDeclaration") found = node;
  });
  const annotation = fieldNode(found, "typeAnnotation");
  if (annotation === undefined) throw new Error(`类型注解没解析出来：${source}`);
  return annotation;
}

function zod(source: string, index: SchemaIndex = new Map()): string {
  return zodOf(typeNodeOf(source), newContext(index));
}

function emptyIndex(): SchemaIndex {
  return new Map();
}

async function indexOf(declarations: string, fileName = "x.d.ts"): Promise<SchemaIndex> {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "typert-schema-"));
  // 紧跟着就登记清理：用例中途失败也不留。
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, fileName), declarations);
  return buildSchemaIndex(dir);
}

describe("ts 2 schema", () => {
  test("关键字与字面量", () => {
    expect(zod("string")).toBe("z.string()");
    expect(zod("number")).toBe("z.number()");
    expect(zod("boolean")).toBe("z.boolean()");
    expect(zod("void")).toBe("z.void()");
    expect(zod("undefined")).toBe("z.undefined()");
    expect(zod("unknown")).toBe("z.unknown()");
    expect(zod("never")).toBe("z.never()");
    expect(zod("null")).toBe("z.literal(null)");
    expect(zod('"a"')).toBe('z.literal("a")');
    expect(zod("1")).toBe("z.literal(1)");
  });

  test("数组与 union（null 排最前，其余照源码顺序）", () => {
    expect(zod("string[]")).toBe("z.array(z.string())");
    expect(zod("string | null")).toBe("z.union([z.literal(null), z.string()])");
    expect(zod('"a" | "b" | null')).toBe(
      'z.union([z.literal(null), z.literal("a"), z.literal("b")])',
    );
  });

  test("对象字面量：字段、optional、readonly", () => {
    expect(zod("{ a: string; b?: number; readonly c: boolean }")).toBe(
      "z.object({\n" +
        "  'a': z.string(),\n" +
        "  'b': z.number().optional(),\n" +
        "  'c': z.boolean().readonly(),\n" +
        "})",
    );
  });

  test("索引签名走 z.record", () => {
    expect(zod("{ [key: string]: number }")).toBe("z.record(z.string(), z.number())");
  });

  test("内置泛型：Array / Record / Promise / ReadonlyArray", () => {
    expect(zod("Array<string>")).toBe("z.array(z.string())");
    expect(zod("ReadonlyArray<string>")).toBe("z.array(z.string()).readonly()");
    expect(zod("Record<string, number>")).toBe("z.record(z.string(), z.number())");
    expect(zod("Promise<string>")).toBe("z.string()");
  });

  test("工具类型：Partial / Readonly / Required / Omit / Pick 改的是对象字段面", async () => {
    const index = await indexOf("export interface Config { readonly a: string; b?: number }");
    expect(zod("Partial<Config>", index)).toBe(
      "z.object({\n  'a': z.string().readonly().optional(),\n  'b': z.number().optional(),\n})",
    );
    expect(zod("Required<Config>", index)).toBe(
      "z.object({\n  'a': z.string().readonly(),\n  'b': z.number(),\n})",
    );
    expect(zod('Omit<Config, "a">', index)).toBe("z.object({\n  'b': z.number().optional(),\n})");
    expect(zod('Omit<Config, "a" | "b">', index)).toBe("z.object({\n\n})");
    expect(zod('Pick<Config, "a">', index)).toBe("z.object({\n  'a': z.string().readonly(),\n})");
    expect(zod('Pick<Config, "a" | "b">', index)).toBe(
      "z.object({\n  'a': z.string().readonly(),\n  'b': z.number().optional(),\n})",
    );
  });

  test("自定义类型就地展开（interface / type / enum）", async () => {
    const index = await indexOf(
      [
        "export interface Point { readonly x: number; y: number }",
        "export type Id = string | number;",
        'export enum Kind { A = "a", B = "b" }',
      ].join("\n"),
    );
    expect(zod("Point", index)).toBe(
      "z.object({\n  'x': z.number().readonly(),\n  'y': z.number(),\n})",
    );
    expect(zod("Id", index)).toBe("z.union([z.string(), z.number()])");
    expect(zod("Kind", index)).toBe('z.union([z.literal("a"), z.literal("b")])');
  });

  // 混合枚举（无初始化器 + 字符串初始化器）在**两条来源**上必须给出同一个值面：
  // `.d.ts` 把隐式值写实成 `Unknown = 0`，`.ts` 只写成员名 —— 而 TS 给无初始化器成员的隐式值是可推断的
  // 数字（0,1,2…），不是成员名。把成员名当值发出去，对端拿到的是字符串，运行期对不上（上游 wire 上是 0）。
  test("无初始化器的枚举成员按 TS 隐式值展开（.ts 与 .d.ts 一致）", async () => {
    const expected = 'z.union([z.literal(0), z.literal("idle"), z.literal("running")])';
    const fromSource = await indexOf(
      [
        "export enum AgentPhase {",
        "  Unknown,",
        "  Idle = 'idle',",
        "  Running = 'running',",
        "}",
      ].join("\n"),
      "models.ts",
    );
    const fromDeclaration = await indexOf(
      [
        "export declare enum AgentPhase {",
        "    Unknown = 0,",
        '    Idle = "idle",',
        '    Running = "running"',
        "}",
      ].join("\n"),
    );
    expect(zod("AgentPhase", fromSource)).toBe(expected);
    expect(zod("AgentPhase", fromDeclaration)).toBe(expected);
  });

  test("递归类型走 z.lazy 自引用", async () => {
    const index = await indexOf("export interface Node { next: Node | null; value: string }");
    expect(zod("Node", index)).toBe(
      "z.object({\n  'next': z.union([z.literal(null), z.lazy(() => NodeRemoteCodec$schema())]),\n  'value': z.string(),\n})",
    );
  });

  test("brand 标记折叠、嵌套 union 展平、类型操作符忽略", () => {
    expect(zod("string & { readonly BRAND: unique symbol }")).toBe(
      "z.intersection(z.string(), z.unknown())",
    );
    expect(zod('("a" | "b") | ("c" | "d")')).toBe(
      'z.union([z.literal("a"), z.literal("b"), z.literal("c"), z.literal("d")])',
    );
    expect(zod("readonly string[]")).toBe("z.array(z.string())");
  });

  test("AsyncIterable 解包（stream 方法的 wire 类型）", () => {
    expect(zod("AsyncIterable<boolean>")).toBe("z.boolean()");
  });

  test("解析不了就报错（与上游同规则：不静默降级成 unknown）", async () => {
    expect(() => zod("Missing")).toThrow(/引用解析失败：Missing/);
    expect(await indexOf("")).toEqual(emptyIndex());
  });
});
