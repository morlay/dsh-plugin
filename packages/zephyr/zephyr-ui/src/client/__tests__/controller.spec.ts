// 控制器的行为：一行的 schema 怎么变成字段表、编辑怎么反映到投影、行消失或 schema 变化时页面怎么变。
//
// 盯的接缝是**describe + 共享表单 → 页面读数**：字段表按真实键与索引展开、secret 槽单独标记、schema 变了只
// 换字段树（草稿不丢）、行不在时 `configured=false`。

import type { SettingsNamespaceView } from "@deepseek-ai/dsh-api-remotes/client";
import z from "@deepseek-ai/schemastery";
import { describe, expect, test } from "@morlay/zephyr-ui/testing";
import { SchemaFormController, fieldKey } from "../schema-form/controller.ts";
import { failureOf } from "../schema-form/draft.ts";
import { SchemaFormHintsDefault } from "../schema-form/hints.ts";
import type { SelectSpec } from "../schema-form/hints.ts";
import { discriminatedConfig } from "../schema-form/testing/discriminated-config.ts";
import { zh } from "../schema-form/locales.ts";

import { fakeDescribe } from "../schema-form/testing/fake-describe.ts";
import { ConfigFormInMemory } from "../schema-form/testing/config-form-in-memory.ts";
import { translateOf } from "../schema-form/testing/translate-stub.ts";

// host 发来的命名空间视图：schema 走一遍 `toJSON()`（与真实流一致）。
/**
 * 判据：值是不是可按 key 读的对象（用例里读的都是上游给的外部形状）。
 * @param value - 任意值。
 * @returns 是不是对象。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 判据：值是不是 JSON 值（`schema.toJSON()` / 命名空间视图的 `schema` 都是这一面）。
 * @param value - 任意值。
 * @returns 是不是 JSON 值。
 */
function isJsonValue(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return true;
  if (Array.isArray(value)) return value.every((item: unknown) => isJsonValue(item));
  if (!isRecord(value)) return false;
  return Object.values(value).every((item) => item === undefined || isJsonValue(item));
}

/**
 * 一份命名空间视图的 `schema` 面（JSON）。
 * @param value - `schema.toJSON()` 的结果。
 * @returns 同一个值（按视图的 `schema` 看）。
 * @throws 它不是 JSON 值。
 */
function jsonOf(value: unknown): SettingsNamespaceView["schema"] {
  if (!isJsonValue(value)) throw new TypeError("[spec] schema 不是 JSON 值");
  return isSchemaJson(value) ? value : "";
}

/**
 * 判据：JSON 值可以填进视图的 `schema` 位（运行期是同一个值；类型面窄于 JSON）。
 * @param value - JSON 值。
 * @returns 能不能填。
 */
function isSchemaJson(value: unknown): value is SettingsNamespaceView["schema"] {
  return isJsonValue(value);
}

/**
 * rehydrate 用的 schema JSON（`new z(...)` 收的是对象）。
 * @param serialized - 草稿 / 视图里存的序列化结果。
 * @returns 同一个值（按对象看）。
 * @throws 它不是对象。
 */
function schemaJsonOf(serialized: unknown): Record<string, unknown> {
  if (!isRecord(serialized)) throw new TypeError("[spec] 序列化的 schema 不是对象");
  return serialized;
}

function view(
  ns: string,
  schema: z,
  overrides: Partial<SettingsNamespaceView> = {},
): SettingsNamespaceView {
  return {
    ns,
    schema: jsonOf(schema.toJSON()),
    value: {},
    autoGenerate: true,
    applies: "live",
    secrets: [],
    revision: 1,
    ...overrides,
  };
}

const t = translateOf(zh);

// 控制器：rehydrate 与校验都用真 schema（与 `ctx.settingsSchema` 同语义）。
function mounted(
  ns: string,
  scope: ConfigFormInMemory,
  describeFace = fakeDescribe([]),
  hints?: {
    selectFor?: (path: readonly string[]) => SelectSpec | undefined;
    sourceFor?: (name: string) => SelectSpec | undefined;
  },
) {
  const controller = new SchemaFormController(ns, {
    form: scope,
    describe: describeFace,
    ...(hints === undefined
      ? {}
      : {
          hints: {
            keysFor: () => [],
            textFor: () => ({}),
            ...(hints.selectFor === undefined ? {} : { selectFor: hints.selectFor }),
            ...(hints.sourceFor === undefined ? {} : { sourceFor: hints.sourceFor }),
          },
        }),
    rehydrate: (serialized) => new z(schemaJsonOf(serialized)),
    t,
    validate: (schema, value) => {
      try {
        Reflect.apply(schema, undefined, [value]);
        return undefined;
      } catch (error) {
        return failureOf(error);
      }
    },
  });
  return { controller, state: () => controller.face().hooks.schemaForm.getSnapshot() };
}

describe("行配置控制器", () => {
  test("行没有被 describe 出来时不给页面（configured=false）", () => {
    const { state } = mounted("missing", new ConfigFormInMemory());

    expect(state()).toMatchObject({ configured: false });
    expect(state().fields.size).toBe(0);
  });

  test("schema 是对象时给出按具体键与索引展开的字段表", () => {
    const describeFace = fakeDescribe([
      view(
        "row",
        z.object({
          retry: z.number(),
          tags: z.array(z.string()),
          models: z.dict(z.string()),
        }),
      ),
    ]);
    const scope = new ConfigFormInMemory({
      value: { retry: 1, tags: ["a", "b"], models: { chat: "m" } },
    });
    const { state } = mounted("row", scope, describeFace);

    expect(state()).toMatchObject({
      configured: true,
      available: true,
      writable: true,
      dirty: false,
    });
    expect([...state().fields.keys()]).toEqual([
      fieldKey([]),
      fieldKey(["retry"]),
      fieldKey(["tags"]),
      fieldKey(["tags", "0"]),
      fieldKey(["tags", "1"]),
      fieldKey(["models"]),
      fieldKey(["models", "chat"]),
    ]);
  });

  test("编辑只落在草稿上，投影立刻反映", () => {
    const describeFace = fakeDescribe([view("row", z.object({ retry: z.number() }))]);
    const scope = new ConfigFormInMemory({ value: { retry: 1 } });
    const { controller, state } = mounted("row", scope, describeFace);
    const face = controller.face();

    face.set(["retry"], 5);

    expect(state()).toMatchObject({ dirty: true });
    expect(state().fields.get(fieldKey(["retry"]))).toMatchObject({ value: 5, overridden: true });
    expect(scope.writes).toEqual([]);
  });

  test("保存走共享配置表单的一次写", async () => {
    const describeFace = fakeDescribe([view("row", z.object({ retry: z.number() }))]);
    const scope = new ConfigFormInMemory({ value: { retry: 1 } });
    const face = mounted("row", scope, describeFace).controller.face();

    face.set(["retry"], 5);
    face.save();

    await Promise.resolve();
    await Promise.resolve();
    expect(scope.writes).toEqual([[{ op: "set", path: ["retry"], value: 5 }]]);
  });

  test("schema 变了只换字段树，草稿不丢", () => {
    const describeFace = fakeDescribe([view("row", z.object({ retry: z.number() }))]);
    const scope = new ConfigFormInMemory({ value: { retry: 1 } });
    const { controller, state } = mounted("row", scope, describeFace);
    controller.face().set(["retry"], 5);

    describeFace.publish([view("row", z.object({ retry: z.number(), label: z.string() }))]);

    // 新字段值里还没有：它不占行，进的是这一层的可添加项。
    expect([...state().fields.keys()]).toEqual([fieldKey([]), fieldKey(["retry"])]);
    expect(
      state()
        .addable.get(fieldKey([]))
        ?.map((option) => option.key),
    ).toEqual(["label"]);
    expect(state().fields.get(fieldKey(["retry"]))).toMatchObject({ value: 5, overridden: true });
  });

  test("数组的项身份重复时不发写，并把消息报到整段校验上", async () => {
    const describeFace = fakeDescribe([
      view(
        "row",
        z.object({
          providers: z.array(z.object({ id: z.string(), url: z.string() })),
        }),
      ),
    ]);
    const scope = new ConfigFormInMemory({ value: { providers: [{ id: "a", url: "u" }] } });
    const { controller, state } = mounted("row", scope, describeFace);
    const face = controller.face();

    face.set(["providers", "1"], { id: "a", url: "v" });
    face.save();

    await Promise.resolve();
    await Promise.resolve();
    expect(scope.writes).toEqual([]);
    expect(state()).toMatchObject({ invalid: true });
    expect(state().violation?.message).toContain("a");
    // 项身份的冲突落在那一项上：行内报错与底部提示同源。
    expect(state().violation?.path).toEqual(["providers", "1"]);
    expect(state().invalidAt.get(fieldKey(["providers", "1"]))).toContain("a");
  });

  test("数组的项身份不重复时照常保存", async () => {
    const describeFace = fakeDescribe([
      view(
        "row",
        z.object({
          providers: z.array(z.object({ id: z.string(), url: z.string() })),
        }),
      ),
    ]);
    const scope = new ConfigFormInMemory({ value: { providers: [{ id: "a", url: "u" }] } });
    const face = mounted("row", scope, describeFace).controller.face();

    face.set(["providers", "1"], { id: "b", url: "v" });
    face.save();

    await Promise.resolve();
    await Promise.resolve();
    expect(scope.writes).toEqual([
      [{ op: "set", path: ["providers", "1"], value: { id: "b", url: "v" } }],
    ]);
  });

  test("共享判别字段 + const 分支的 intersect 顶层也能出页面", () => {
    const describeFace = fakeDescribe([
      view(
        "row",
        z.intersect([
          z.object({ shared: z.string(), type: z.union(["foo", "bar"]).required() }),
          z.union([
            z.object({ type: z.const("foo").required(), value: z.number().default(114514) }),
            z.object({ type: z.const("bar").required(), text: z.string() }),
          ]),
        ]),
      ),
    ]);
    const scope = new ConfigFormInMemory({ value: { shared: "s", type: "foo", value: 3 } });
    const { state } = mounted("row", scope, describeFace);

    expect(state()).toMatchObject({ configured: true, available: true });
    expect([...state().fields.keys()]).toEqual([
      fieldKey([]),
      fieldKey(["shared"]),
      fieldKey(["type"]),
      fieldKey(["value"]),
    ]);
  });

  test("schema rehydrate 不了或段根不是对象时不给页面", () => {
    // 「rehydrate 不了」的样本：`schema` 不是对象（JSON 里的字符串）——视图类型允许，投影时才炸。
    const broken = fakeDescribe([{ ...view("row", z.object({})), schema: "nonsense" }]);
    expect(mounted("row", new ConfigFormInMemory(), broken).state()).toMatchObject({
      configured: false,
    });

    const notObject = fakeDescribe([view("row", z.string())]);
    expect(mounted("row", new ConfigFormInMemory(), notObject).state()).toMatchObject({
      configured: false,
    });
  });

  test("secret 槽按路径标出来（值本身不回传）", () => {
    const describeFace = fakeDescribe([
      view("row", z.object({ key: z.string().role("secret") }), {
        secrets: [{ path: ["key"], set: true }],
      }),
    ]);
    const { state } = mounted("row", new ConfigFormInMemory(), describeFace);

    expect(state().secrets.get(fieldKey(["key"]))).toBe(true);
  });

  test("收掉之后不再跟着 describe 变化", () => {
    const describeFace = fakeDescribe([view("row", z.object({ retry: z.number() }))]);
    const { controller, state } = mounted(
      "row",
      new ConfigFormInMemory({ value: { retry: 1 } }),
      describeFace,
    );

    controller.dispose();
    describeFace.publish([view("row", z.object({ retry: z.number(), label: z.string() }))]);

    expect([...state().fields.keys()]).toEqual([fieldKey([]), fieldKey(["retry"])]);
  });
});

describe("字段的候选值", () => {
  test("提示面注册的候选出现在读数里，依赖的兄弟字段一改就重算", () => {
    const schema = z.object({
      models: z.dict(
        z.object({
          provider: z.string().role("select"),
          model: z.string().role("select"),
        }),
      ),
    });
    const describeFace = fakeDescribe([view("session-mode", schema)]);
    const scope = new ConfigFormInMemory({
      value: { models: { coding: { provider: "a", model: "m1" } } },
    });
    const { controller, state } = mounted("session-mode", scope, describeFace, {
      selectFor: (path) => {
        if (path.length !== 3) return undefined;
        if (path[2] === "provider") return { options: () => [{ value: "a" }, { value: "b" }] };
        if (path[2] !== "model") return undefined;
        return {
          dependsOn: [["provider"]],
          options: (read) =>
            read(["provider"]) === "b" ? [{ value: "m2", label: "b 家的 m2" }] : [{ value: "m1" }],
        };
      },
    });

    expect(state().options.get(fieldKey(["models", "coding", "provider"]))).toEqual([
      { value: "a" },
      { value: "b" },
    ]);
    expect(state().options.get(fieldKey(["models", "coding", "model"]))).toEqual([{ value: "m1" }]);

    controller.face().set(["models", "coding", "provider"], "b");

    expect(state().options.get(fieldKey(["models", "coding", "model"]))).toEqual([
      { value: "m2", label: "b 家的 m2" },
    ]);
  });

  test("字面量集合的 union 自带候选，不用业务注册", () => {
    const describeFace = fakeDescribe([
      view("row", z.object({ journalMode: z.union(["wal", "delete"]) })),
    ]);
    const scope = new ConfigFormInMemory({ value: { journalMode: "wal" } });
    const { state } = mounted("row", scope, describeFace);

    expect(state().options.get(fieldKey(["journalMode"]))).toEqual([
      { value: "wal" },
      { value: "delete" },
    ]);
  });

  test("没注册候选的字段没有 options（仍旧是文本编辑）", () => {
    const describeFace = fakeDescribe([view("row", z.object({ note: z.string() }))]);
    const scope = new ConfigFormInMemory({ value: { note: "x" } });
    const { state } = mounted("row", scope, describeFace);

    expect(state().options.get(fieldKey(["note"]))).toBeUndefined();
  });
});

describe("增删项走完整条路（投影 → 草稿 → 写）", () => {
  const schema = z.object({
    models: z.dict(z.string().default("x")),
    tags: z.array(z.number().default(7)),
  });

  test("字典加键：立刻出现在投影里，值取该节点的默认值，保存写出这一项", async () => {
    const describeFace = fakeDescribe([view("row", schema)]);
    const scope = new ConfigFormInMemory({ value: { models: {}, tags: [] } });
    const { controller, state } = mounted("row", scope, describeFace);

    controller.face().addKey(["models"], "chat");

    expect(state().walked.map((item) => item.path.join("."))).toContain("models.chat");
    expect(state().fields.get(fieldKey(["models", "chat"]))).toMatchObject({
      value: "x",
      staged: true,
    });

    controller.face().save();
    await Promise.resolve();
    await Promise.resolve();

    expect(scope.writes).toEqual([[{ op: "set", path: ["models", "chat"], value: "x" }]]);
  });

  test("数组追加项：新项出现，值取 item 的默认值", () => {
    const describeFace = fakeDescribe([view("row", schema)]);
    const scope = new ConfigFormInMemory({ value: { models: {}, tags: [] } });
    const { controller, state } = mounted("row", scope, describeFace);

    controller.face().appendItem(["tags"]);

    expect(state().walked.map((item) => item.path.join("."))).toContain("tags.0");
    expect(state().fields.get(fieldKey(["tags", "0"]))).toMatchObject({ value: 7 });
  });

  test("行 schema 换了之后，加进来的项跟着新 schema 取默认值", () => {
    const describeFace = fakeDescribe([view("row", z.object({ models: z.dict(z.string()) }))]);
    const scope = new ConfigFormInMemory({ value: { models: {} } });
    const { controller, state } = mounted("row", scope, describeFace);

    describeFace.publish([view("row", z.object({ models: z.dict(z.string().default("new")) }))]);
    controller.face().addKey(["models"], "chat");

    expect(state().fields.get(fieldKey(["models", "chat"]))).toMatchObject({ value: "new" });
  });

  test("草稿标记：本页改过的字段 staged=true，撤回后回到 false", () => {
    const describeFace = fakeDescribe([view("row", schema)]);
    const scope = new ConfigFormInMemory({ value: { models: {}, tags: [] } });
    const { controller, state } = mounted("row", scope, describeFace);
    const face = controller.face();

    face.set(["models", "chat"], "y");
    expect(state().fields.get(fieldKey(["models", "chat"]))).toMatchObject({ staged: true });

    face.revert(["models", "chat"]);
    // 撤回之后这一项本来就不在值里：它又退回"还没配"，页面上不再占行。
    expect(state().walked.map((item) => item.path.join("."))).not.toContain("models.chat");
  });
});

// 判别式行 Config 的两个场景：切换另一支、从候选补一个字段。
describe("判别式行 Config 的切换与补字段", () => {
  const value = { type: "sqlite", path: "/tmp/a.db" };

  test("切到另一支：type 行显示新值，那一支的字段跟着出现", () => {
    const describeFace = fakeDescribe([view("session-rdb", discriminatedConfig)]);
    const scope = new ConfigFormInMemory({ value: { ...value } });
    const { controller, state } = mounted("session-rdb", scope, describeFace);

    controller.face().set(["type"], "postgres");

    expect(state().fields.get(fieldKey(["type"]))?.value).toBe("postgres");
    const paths = state().walked.map((item) => item.path.join("."));
    expect(paths).toContain("connectionString");
    expect(paths).not.toContain("path");
    expect(
      state()
        .addable.get(fieldKey([]))
        ?.map((option) => option.key),
    ).toEqual(["schema", "preparedSessionCacheSize"]);
  });

  test("从候选补一个带默认值的字段：行出现，值取默认值", () => {
    const describeFace = fakeDescribe([view("session-rdb", discriminatedConfig)]);
    const scope = new ConfigFormInMemory({ value: { ...value } });
    const { controller, state } = mounted("session-rdb", scope, describeFace);
    controller.face().set(["type"], "postgres");

    controller.face().addKey([], "schema");

    expect(state().fields.get(fieldKey(["schema"]))?.value).toBe("public");
    expect(state().walked.map((item) => item.path.join("."))).toContain("schema");
    expect(
      state()
        .addable.get(fieldKey([]))
        ?.map((option) => option.key),
    ).toEqual(["preparedSessionCacheSize"]);
  });
});

describe("按 role 认领的候选源", () => {
  test("`role('select', { source })` 用那个具名源，并随依赖的兄弟字段重算", () => {
    const schema = z.object({
      models: z.dict(
        z.object({
          provider: z.string().role("select", { source: "llm-providers" }),
          model: z.string().role("select", { source: "llm-models" }),
        }),
      ),
    });
    const describeFace = fakeDescribe([view("session-mode", schema)]);
    const scope = new ConfigFormInMemory({
      value: { models: { coding: { provider: "a", model: "m1" } } },
    });
    // 具名源是业务注册的：这里给两个，第二个声明依赖 provider。
    const sources: Record<string, SelectSpec> = {
      "llm-providers": { options: () => [{ value: "a" }, { value: "b" }] },
      "llm-models": {
        dependsOn: [["provider"]],
        options: (read) => (read(["provider"]) === "b" ? [{ value: "m2" }] : [{ value: "m1" }]),
      },
    };
    const { controller, state } = mounted("session-mode", scope, describeFace, {
      sourceFor: (name) => sources[name],
    });

    expect(state().options.get(fieldKey(["models", "coding", "provider"]))).toEqual([
      { value: "a" },
      { value: "b" },
    ]);
    expect(state().options.get(fieldKey(["models", "coding", "model"]))).toEqual([{ value: "m1" }]);

    controller.face().set(["models", "coding", "provider"], "b");

    expect(state().options.get(fieldKey(["models", "coding", "model"]))).toEqual([{ value: "m2" }]);
  });

  test("没注册那个源：字段退回文本编辑", () => {
    const schema = z.object({ provider: z.string().role("select", { source: "missing" }) });
    const describeFace = fakeDescribe([view("row", schema)]);
    const scope = new ConfigFormInMemory({ value: { provider: "a" } });
    const { state } = mounted("row", scope, describeFace, { sourceFor: () => undefined });

    expect(state().options.get(fieldKey(["provider"]))).toBeUndefined();
  });
});

describe("role 的 extra 一路到候选（真提示面）", () => {
  test("`role('select', { source })` 认领真实注册的源", () => {
    const hints = new SchemaFormHintsDefault();
    hints.source("llm-providers", {
      options: () => [
        { value: "mine", label: "自建" },
        { value: "openai", label: "OpenAI" },
      ],
    });
    const describeFace = fakeDescribe([
      view("row", z.object({ provider: z.string().role("select", { source: "llm-providers" }) })),
    ]);
    const scope = new ConfigFormInMemory({ value: { provider: "mine" } });
    const { state } = mounted("row", scope, describeFace, {
      sourceFor: (name) => hints.sourceFor(name),
    });

    // 走完 toJSON → rehydrate → 投影 → extra：这一环断了就只剩文本输入。
    expect(state().options.get(fieldKey(["provider"]))).toEqual([
      { value: "mine", label: "自建" },
      { value: "openai", label: "OpenAI" },
    ]);
  });
});
