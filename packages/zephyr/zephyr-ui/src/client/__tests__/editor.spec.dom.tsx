// 行式编辑器的行为：行结构（行号 / `key: value` / 结构行 / 注释）、折叠、行内编辑（点开、提交、撤销）、
// 容器尾部的添加行（敲键名或粘贴 JSON）、成员行的移除、以及字段槽的命中与兜底。
//
// 盯的接缝是**读数 → 行 → 动作**：一行画什么由字段树与草稿状态决定，一次交互只产生一个动作。

import { act, fireEvent, render, screen } from "@testing-library/react";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import z from "@deepseek-ai/schemastery";
import { describe, expect, test } from "@morlay/zephyr-ui/testing";
import { vi } from "vitest";
import {
  addableAt,
  fieldKey,
  SchemaFormController,
  type SchemaFormActions,
  type SchemaFormFace,
  type SchemaFormState,
} from "../schema-form/controller.ts";
import { zh } from "../schema-form/locales.ts";
import { localizedDescription } from "../schema-form/testing/schemastery-limits.ts";
import type { SchemaFormNeededProps } from "../schema-form/SchemaForm.tsx";
import { htmlOf, htmlOfMaybe, htmlOfValue, inputOf, textAreaOf } from "./support/dom.ts";
import { translateOf } from "../schema-form/testing/translate-stub.ts";
import css from "../schema-form/schema-form.module.css";
import { SchemaForm } from "../schema-form/SchemaForm.tsx";
import { projectNode, walkFields, type FieldNode } from "../schema-form/schema-node.ts";
import { fakeDescribe } from "../schema-form/testing/fake-describe.ts";
import {
  ConfigFormInMemory,
  type Section,
} from "../schema-form/testing/config-form-in-memory.ts";
import type { SettingsNamespaceView } from "@deepseek-ai/dsh-api-remotes/client";

/**
 * 值是不是可按 key 读的对象（外部形状的读口：本 spec 只用到这一条）。
 * @param value - 任意值。
 * @returns 是不是对象。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 判据：值是不是 JSON 值（`schema.toJSON()` 的返回面）。
 *
 * `as const` 的 JSON 面只认原语、数组与表：运行期按同一条规则走一遍（不猜、不收窄不了的东西）。
 * @param value - 任意值。
 * @returns 是不是 JSON 值。
 */
function isJsonValue(value: unknown): value is SettingsNamespaceView["schema"] {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return true;
  if (Array.isArray(value)) return value.every((item: unknown) => isJsonValue(item));
  if (!isRecord(value)) return false;
  return Object.values(value).every((item) => item === undefined || isJsonValue(item));
}
import { notifyResize, stubResizeObserver } from "../schema-form/testing/resize-observer-stub.ts";
import type {
  SchemaFieldOwnerProps,
} from "../schema-form/slot-contract.ts";

// 官方 Tooltip 的气泡要 ResizeObserver 才可见；happy-dom 没有它（替身只让气泡进入可见态）。
stubResizeObserver();
// 官方 `Tooltip` 只认指针进入（`pointerType === "mouse"`），并且要求 `(any-hover: hover)` 匹配；happy-dom 两个都没有。
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: query === "(any-hover: hover)",
  media: query,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
}));

// 指针进入是官方 `Tooltip` 的触发方式（`mouseEnter` 在 React 里不会合成 `pointerenter`）。
function hover(el: HTMLElement): void {
  fireEvent.pointerEnter(el, { pointerType: "mouse" });
}

// happy-dom 没有布局：`scrollWidth` / `clientWidth` 都是 0，截断判据永远不成立（也就永远不挂浮层）。这里显式给出这两个
// 读数，再让 `ResizeObserver` 替身通知一次——真机上「盒子宽度变了」是浏览器通知的，用例里就是这一下。
function sized(el: HTMLElement, box: { content: number; visible: number }): void {
  act(() => {
    Object.defineProperty(el, "scrollWidth", { configurable: true, value: box.content });
    Object.defineProperty(el, "clientWidth", { configurable: true, value: box.visible });
    notifyResize();
  });
}

const t = translateOf(zh);
const resolveText = (text: string | Readonly<Record<string, string>>): string =>
  typeof text === "string" ? text : (text["zh"] ?? text["en"] ?? "");

function actions(): SchemaFormActions {
  return {
    set: vi.fn(),
    setText: vi.fn(),
    clear: vi.fn(),
    appendItem: vi.fn(),
    removeItem: vi.fn(),
    addKey: vi.fn(),
    removeKey: vi.fn(),
    revert: vi.fn(),
    save: vi.fn(),
    discard: vi.fn(),
  };
}

// 一段配置的读数：字段树来自真 schema，值决定排出的行。
function bench(schema: z, value: unknown, overrides: Partial<SchemaFormState> = {}) {
  const root: FieldNode = projectNode(new z(schema.toJSON()));
  const walked = walkFields(root, value);
  const fields = new Map(
    walked.map((item) => [
      JSON.stringify(item.path),
      {
        value: pick(value, item.path),
        text: undefined,
        invalid: undefined,
        overridden: false,
        staged: false,
      },
    ]),
  );
  const state: SchemaFormState = {
    available: true,
    writable: true,
    dirty: false,
    invalid: false,
    saving: false,
    failed: false,
    configured: true,
    root,
    walked,
    fields,
    secrets: new Map(),
    texts: new Map(),
    options: new Map(),
    invalidAt: new Map(),
    // 可添加项按控制器同一算法：值里没有的声明字段就是这一层的候选。
    addable: new Map(
      walked.flatMap((item) => {
        const candidates = addableAt(item.node, item.path, pick(value, item.path), undefined);
        return candidates.length === 0 ? [] : [[JSON.stringify(item.path), candidates] as const];
      }),
    ),
    violation: undefined,
    ...overrides,
  };
  const store = createSnapshotStore(state);
  const calls = actions();
  const face: SchemaFormFace = { hooks: { schemaForm: store }, ...calls };
  const claimed: unknown[] = [];
  const props = {
    ns: "row",
    face,
    t,
    resolveText,
    // 形参由 `satisfies` 的上下文给出（`claimed` 记下每次槽链问到的 owner）。
    renderSlotChain: (_key, owner, opts) => {
      claimed.push(owner);
      return opts?.fallback ?? null;
    },
  } satisfies SchemaFormNeededProps;
  return { props, face, state, claimed, calls };
}

/**
 * 一份命名空间视图（`fakeDescribe` 要的形状）：`schema` 是序列化结果，其余是 host 侧的元信息。
 * @param schema - `schema.toJSON()` 的结果。
 * @returns 命名空间视图。
 */
function describeViewOf(schema: unknown): SettingsNamespaceView {
  if (!isJsonValue(schema)) throw new TypeError("[spec] schema.toJSON() 不是 JSON 值");
  return {
    ns: "row",
    schema,
    value: {},
    autoGenerate: true,
    applies: "live",
    secrets: [],
    revision: 1,
  };
}

/**
 * 配置段的值（控制器按段读写：`unknown` 收成 `Section`）。
 * @param value - 用例给的值。
 * @returns 段。
 * @throws 不是对象。
 */
function sectionOf(value: unknown): Section {
  if (!isRecord(value)) throw new TypeError("[spec] 段必须是对象");
  return value;
}

/**
 * 反序列化的 schema（`new z(...)` 收的就是那份 JSON）。
 * @param serialized - 草稿里存的序列化结果。
 * @returns 可以直接 `new z(...)` 的对象。
 * @throws 不是对象。
 */
function schemaJsonOf(serialized: unknown): Record<string, unknown> {
  if (!isRecord(serialized)) throw new TypeError("[spec] 序列化的 schema 不是对象");
  return serialized;
}

function pick(value: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((node, key) => {
    if (Array.isArray(node)) return node[Number(key)];
    if (typeof node === "object" && node !== null) return Reflect.get(node, key);
    return undefined;
  }, value);
}

// 一行的渲染文本（去掉行号列、折叠按钮、行为按钮与空白）。
function rowText(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-line]")].map((row) => {
    const body = row.querySelector('[data-role="body"]') ?? row;
    const clone = htmlOfValue(body.cloneNode(true));
    for (const el of clone.querySelectorAll(
      '[data-role="fold"],[data-role="actions"],[data-role="number"],[data-role="variant"],[data-role="option"]',
    )) {
      el.remove();
    }
    return (clone.textContent ?? "").replace(/\s+/g, " ").trim();
  });
}

// 一行字段的值节点（避开行号等文本）。
function valueOf(container: HTMLElement, path: string): HTMLElement {
  const row = container.querySelector(`[data-field-path="${path}"][data-line="field"]`);
  if (row === null) throw new Error(`no field row ${path}`);
  const value = row.querySelector("[data-tone]");
  if (value === null) throw new Error(`no value in ${path}`);
  return htmlOfValue(value);
}

describe("行式编辑器", () => {
  test("按行画出对象：结构行 + `key: value` 行，行号连续", () => {
    const { props } = bench(z.object({ retry: z.number(), note: z.string() }), {
      retry: 3,
      note: "hi",
    });
    const { container } = render(<SchemaForm {...props} />);

    expect(rowText(container)).toEqual(["{", "retry: 3", 'note: "hi"', "}"]);
    expect(
      [...container.querySelectorAll("[data-line] > span:first-child")].map((el) => el.textContent),
    ).toEqual(["1", "2", "3", "4"]);
  });

  test("schema 的说明画成注释行（在字段行上方）", () => {
    // `description()` 的类型签名只写 string，meta 实际接受字典（与源码同一处放行）。
    const localized = localizedDescription({ zh: "重试次数", en: "retries" });
    const schema = z.object({ retry: z.number().description(localized) });
    const { props } = bench(schema, { retry: 1 });
    const { container } = render(<SchemaForm {...props} />);

    expect(rowText(container)).toEqual(["{", "// 重试次数", "retry: 1", "}"]);
  });

  test("数组画成 `[ ... ]`，每项一行（下标淡显）", () => {
    const { props } = bench(z.object({ tags: z.array(z.string()) }), { tags: ["x", "y"] });
    const { container } = render(<SchemaForm {...props} />);

    expect(rowText(container)).toEqual(["{", "tags: [", '0 "x"', '1 "y"', "]", "}"]);
  });

  test("折叠把子树收起来，再点一次展开", () => {
    const { props } = bench(z.object({ limits: z.object({ depth: z.number() }) }), {
      limits: { depth: 1 },
    });
    const { container } = render(<SchemaForm {...props} />);

    expect(rowText(container)).toEqual(["{", "limits: {", "depth: 1", "}", "}"]);

    fireEvent.click(screen.getAllByRole("button", { name: zh.toggleGroup })[1]!);

    expect(rowText(container)).toEqual(["{", "limits: {…}", "}"]);
  });

  test("值点开就能改：编辑态是行内输入，提交把原文交给草稿", () => {
    const { props, calls } = bench(z.object({ retry: z.number() }), { retry: 3 });
    const { container } = render(<SchemaForm {...props} />);

    fireEvent.click(valueOf(container, "retry"));
    const input = inputOf(container, '[data-line="field"] input');
    expect(input.value).toBe("3");

    fireEvent.change(input, { target: { value: "12" } });
    expect(calls.setText).toHaveBeenCalledWith(["retry"], "12", expect.any(Function));
  });

  test("Esc 撤销这一行的草稿，输入框收起", () => {
    const { props, calls } = bench(z.object({ retry: z.number() }), { retry: 3 });
    const { container } = render(<SchemaForm {...props} />);

    fireEvent.click(valueOf(container, "retry"));
    fireEvent.keyDown(container.querySelector('[data-line="field"] input')!, { key: "Escape" });

    expect(calls.revert).toHaveBeenCalledWith(["retry"]);
    expect(container.querySelector('[data-line="field"] input')).toBeNull();
  });

  test("只读字段点不开（不可编辑）", () => {
    const { props } = bench(z.object({ kind: z.const("api") }), { kind: "api" });
    const { container } = render(<SchemaForm {...props} />);

    fireEvent.click(valueOf(container, "kind"));

    expect(container.querySelector('[data-line="field"] input')).toBeNull();
    expect(rowText(container)).toContain('kind: "api"');
  });

  test("对象的添加入口只列还没配的声明字段，选中即加成", () => {
    const { props, calls } = bench(z.object({ models: z.dict(z.string()), note: z.string() }), {
      models: {},
    });
    const { container } = render(<SchemaForm {...props} />);

    // 声明了、值里没有的字段不占行（它在候选里）。
    expect(rowText(container)).toEqual(["{", "models: {", "}", "}"]);
    fireEvent.focus(screen.getByPlaceholderText(zh.addProperty));
    fireEvent.click(screen.getByRole("menuitem", { name: "note" }));

    expect(calls.addKey).toHaveBeenCalledWith([], "note");
  });

  test("字典的添加输入：敲键名发 addKey，粘贴 JSON 整段赋值", () => {
    const { props, calls } = bench(z.object({ models: z.dict(z.string()) }), { models: {} });
    render(<SchemaForm {...props} />);

    const typed = screen.getByPlaceholderText(zh.addKey);
    fireEvent.change(typed, { target: { value: "chat" } });
    fireEvent.keyDown(typed, { key: "Enter" });
    expect(calls.addKey).toHaveBeenCalledWith(["models"], "chat");

    fireEvent.change(typed, { target: { value: '{"a":"b"}' } });
    fireEvent.keyDown(typed, { key: "Enter" });
    expect(calls.set).toHaveBeenCalledWith(["models"], { a: "b" });
  });

  test("数组的添加入口追加空项，粘贴 JSON 则整段赋值", () => {
    const { props, calls } = bench(z.object({ tags: z.array(z.string()) }), { tags: [] });
    render(<SchemaForm {...props} />);

    const add = screen.getByPlaceholderText(zh.addItemPaste);
    fireEvent.change(add, { target: { value: "x" } });
    fireEvent.keyDown(add, { key: "Enter" });
    expect(calls.appendItem).toHaveBeenCalledWith(["tags"]);

    fireEvent.change(add, { target: { value: '["a","b"]' } });
    fireEvent.keyDown(add, { key: "Enter" });
    expect(calls.set).toHaveBeenCalledWith(["tags"], ["a", "b"]);
  });

  test("成员行能移除：数组项按索引、字典键按键名", () => {
    const list = bench(z.object({ tags: z.array(z.string()) }), { tags: ["x"] });
    const first = render(<SchemaForm {...list.props} />);
    fireEvent.click(screen.getAllByRole("button", { name: zh.removeItem })[0]!);
    expect(list.calls.removeItem).toHaveBeenCalledWith(["tags"], 0);
    first.unmount();

    const map = bench(z.object({ models: z.dict(z.string()) }), { models: { chat: "m" } });
    render(<SchemaForm {...map.props} />);
    fireEvent.click(screen.getAllByRole("button", { name: zh.removeItem })[0]!);
    expect(map.calls.removeKey).toHaveBeenCalledWith(["models"], "chat");
  });

  test("非法草稿在行内给出消息", () => {
    const schema = z.object({ retry: z.number() });
    const root: FieldNode = projectNode(new z(schema.toJSON()));
    const walked = walkFields(root, { retry: 1 });
    const state: SchemaFormState = {
      available: true,
      writable: true,
      dirty: true,
      invalid: true,
      saving: false,
      failed: false,
      configured: true,
      root,
      walked,
      fields: new Map([
        [
          JSON.stringify([]),
          {
            value: { retry: "x" },
            text: undefined,
            invalid: undefined,
            overridden: false,
            staged: false,
          },
        ],
        [
          JSON.stringify(["retry"]),
          {
            value: 1,
            text: "x",
            invalid: zh.invalidNumber,
            overridden: true,
            staged: true,
          },
        ],
      ]),
      secrets: new Map(),
      texts: new Map(),
      options: new Map(),
      addable: new Map(),
      invalidAt: new Map(),
      violation: undefined,
    };
    const store = createSnapshotStore(state);
    const face: SchemaFormFace = {
      hooks: { schemaForm: store },
      ...actions(),
    };
    const props = {
      ns: "row",
      face,
      t,
      resolveText,
      renderSlotChain: (_k, _o, opts) => opts?.fallback ?? null,
    } satisfies SchemaFormNeededProps;
    const { container } = render(<SchemaForm {...props} />);

    // 消息占的是注释位（红字），不再挤在值后面。
    expect(screen.getByText(`// ${zh.invalidNumber}`)).toBeTruthy();
    expect(
      container
        .querySelector('[data-line="field"][data-field-path="retry"]')
        ?.getAttribute("data-invalid"),
    ).toBe("true");
  });

  test("字段槽命中时值位置换成注册方的节点", () => {
    const { props } = bench(z.object({ retry: z.number() }), { retry: 3 });
    const claimedProps = {
      ...props,
      renderSlotChain: (_key: string, owner: SchemaFieldOwnerProps) =>
        owner.path[0] === "retry" ? <span data-testid="claimed">自定义</span> : null,
    } satisfies SchemaFormNeededProps;
    const { container } = render(<SchemaForm {...claimedProps} />);

    expect(screen.getByTestId("claimed")).toBeTruthy();
    expect(rowText(container)).toContain("retry: 自定义");
  });

  test("保存按钮只在脏的时候可点，点它走控制器的保存", () => {
    const clean = bench(z.object({ retry: z.number() }), { retry: 3 });
    const first = render(<SchemaForm {...clean.props} />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: zh.save }).disabled).toBe(
      true,
    );
    first.unmount();

    const dirty = bench(z.object({ retry: z.number() }), { retry: 3 }, { dirty: true });
    render(<SchemaForm {...dirty.props} />);
    fireEvent.click(screen.getByRole("button", { name: zh.save }));
    expect(dirty.calls.save).toHaveBeenCalled();
  });

  test("行没有被描述出来时只给一行说明", () => {
    const { props } = bench(
      z.object({ retry: z.number() }),
      { retry: 3 },
      { configured: false, available: false },
    );
    render(<SchemaForm {...props} />);

    expect(screen.getByText(zh.noSchema)).toBeTruthy();
  });
});

describe("选择器与只读字段", () => {
  test("有候选的字段画成选择器，选中即写值", () => {
    const { props, calls } = bench(
      z.object({ journal: z.union(["wal", "delete"]) }),
      { journal: "wal" },
      {
        options: new Map([[JSON.stringify(["journal"]), [{ value: "wal" }, { value: "delete" }]]]),
      },
    );
    const { container } = render(<SchemaForm {...props} />);

    // 触发元素自己就是值：同一个值不画两遍；箭头是图标（不是文本字符）。
    expect(rowText(container)).toEqual(["{", 'journal: "wal"', "}"]);
    expect(screen.getByRole("button", { name: "journal" }).querySelector("svg")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "journal" }));
    fireEvent.click(screen.getByRole("menuitem", { name: '"delete"' }));

    expect(calls.set).toHaveBeenCalledWith(["journal"], "delete");
  });

  test("disabled 字段（装配事实）画出值但点不开编辑，注释里标只读", () => {
    const schema = z.object({ cwd: z.string().default("/tmp").disabled().description("基准目录") });
    const { props } = bench(schema, { cwd: "/tmp" });
    const { container } = render(<SchemaForm {...props} />);

    expect(rowText(container)).toEqual(["{", "// 基准目录 · 只读", 'cwd: "/tmp"', "}"]);
    fireEvent.click(htmlOf(container, '[data-tone="string"]'));
    expect(container.querySelector('[data-line="field"] input')).toBeNull();
  });
});

describe("union 与布局", () => {
  test("按当前值的形状画：数组是 `[ ... ]`，字符串是值行，行尾给形状切换", () => {
    const schema = z.object({ access: z.union([z.array(z.string()), z.string()]) });
    const asList = bench(schema, { access: ["rw:/tmp"] });
    const first = render(<SchemaForm {...asList.props} />);
    expect(rowText(first.container)).toEqual(["{", "access: [", '0 "rw:/tmp"', "]", "}"]);
    expect(screen.getByRole("button", { name: zh.switchVariant })).toBeTruthy();
    first.unmount();

    const asText = bench(schema, { access: "rw:/tmp" });
    const second = render(<SchemaForm {...asText.props} />);
    expect(rowText(second.container)).toEqual(["{", 'access: "rw:/tmp"', "}"]);
  });

  test("切换形状：把目标变体的值交给草稿", () => {
    const { props, calls } = bench(
      z.object({ access: z.union([z.array(z.string()), z.string()]) }),
      {
        access: "rw:/tmp",
      },
    );
    render(<SchemaForm {...props} />);

    fireEvent.click(screen.getByRole("button", { name: zh.switchVariant }));
    fireEvent.click(screen.getByRole("menuitem", { name: "[ ]" }));

    expect(calls.set).toHaveBeenCalledWith(["access"], []);
  });

  test("判别式 union 的切换画在标签行上，选中即写标签值", () => {
    const schema = z.union([
      z.object({ type: z.const("sqlite"), path: z.string() }),
      z.object({ type: z.const("postgres"), connectionString: z.string() }),
    ]);
    const { props, calls } = bench(schema, { type: "sqlite", path: "/tmp/a.db" });
    const { container } = render(<SchemaForm {...props} />);

    // 值是 const：页面上只出现一份，就是那个切换触发（不再「值 + 触发」两遍）。
    expect(rowText(container)).toEqual(["{", "type:", 'path: "/tmp/a.db"', "}"]);
    expect(container.querySelectorAll('[data-role="variant"]')).toHaveLength(1);
    expect(container.textContent?.match(/"sqlite"/g)).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: zh.switchVariant }));
    fireEvent.click(screen.getByRole("menuitem", { name: '"postgres"' }));

    expect(calls.set).toHaveBeenCalledWith(["type"], "postgres");
  });

  test("缩进只推行内容：行号列固定，添加输入与闭合括号同一行", () => {
    const { props } = bench(z.object({ limits: z.object({ depth: z.number() }) }), {
      limits: { depth: 1 },
    });
    const { container } = render(<SchemaForm {...props} />);

    const rows = [...container.querySelectorAll("[data-line]")];
    // 每一行的第一个子节点都是行号列（缩进不推它）。
    for (const row of rows) {
      expect(row.children[0]?.getAttribute("data-role")).toBe("number");
    }
    // 一行的内容区缩进（行号列不在里面）。
    const indentOf = (row: Element | undefined): string =>
      htmlOfMaybe(row, '[data-role="body"]')?.style.paddingLeft ?? "";
    // 第一层就缩进一格，第二层再一格；根的 `{` 不缩进。
    expect(indentOf(rows.find((row) => row.getAttribute("data-field-path") === "limits"))).toBe(
      "14px",
    );
    expect(
      indentOf(rows.find((row) => row.getAttribute("data-field-path") === "limits.depth")),
    ).toBe("28px");
    expect(indentOf(rows[0])).toBe("0px");
    // 闭合行自带添加入口（不是另起一行）；对象的声明字段都配齐时不给输入框。
    const rootClose = (scope: HTMLElement): HTMLElement =>
      htmlOf(scope, '[data-line="close"][data-field-path=""]');
    expect(rootClose(container).querySelector("input")).toBeNull();

    const withGap = bench(z.object({ limits: z.object({ depth: z.number() }), note: z.string() }), {
      limits: { depth: 1 },
    });
    const second = render(<SchemaForm {...withGap.props} />);
    expect(rootClose(second.container).querySelector("input")).toBeTruthy();
  });

  test("带换行的值点开是多行输入：Enter 不提交，原文进草稿", () => {
    const { props, calls } = bench(z.object({ note: z.string() }), { note: "a\nb" });
    const { container } = render(<SchemaForm {...props} />);

    fireEvent.click(valueOf(container, "note"));
    const area = textAreaOf(container, '[data-line="field"] textarea');
    expect(area.value).toBe("a\nb");

    fireEvent.change(area, { target: { value: "a\nb\nc" } });
    expect(calls.setText).toHaveBeenCalledWith(["note"], "a\nb\nc", expect.any(Function));
  });

  test("有覆盖的字段：注释里不写「已覆盖」，行尾给「恢复默认」，点它发 clear", () => {
    const { props, calls } = bench(
      z.object({ retry: z.number() }),
      { retry: 3 },
      {
        fields: new Map([
          [
            JSON.stringify(["retry"]),
            {
              value: 3,
              text: undefined,
              invalid: undefined,
              overridden: true,
              staged: false,
            },
          ],
        ]),
      },
    );
    const { container } = render(<SchemaForm {...props} />);

    expect(container.textContent).not.toContain("已覆盖");
    fireEvent.click(screen.getByRole("button", { name: zh.reset }));

    expect(calls.clear).toHaveBeenCalledWith(["retry"]);
  });

  test("没有覆盖的字段不给「恢复默认」", () => {
    const { props } = bench(z.object({ retry: z.number() }), { retry: 3 });
    render(<SchemaForm {...props} />);

    expect(screen.queryByRole("button", { name: zh.reset })).toBeNull();
  });

  test("复制这一行的值：字符串带引号进剪贴板", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const { props } = bench(z.object({ note: z.string() }), { note: "hi" });
    render(<SchemaForm {...props} />);

    fireEvent.click(screen.getByRole("button", { name: zh.copyValue }));

    expect(writeText).toHaveBeenCalledWith('"hi"');
  });

  test("点行号选中这一行", () => {
    const { props } = bench(z.object({ retry: z.number() }), { retry: 3 });
    const { container } = render(<SchemaForm {...props} />);
    const row = htmlOf(container, '[data-field-path="retry"]');

    expect(row.getAttribute("data-selected")).toBeNull();
    fireEvent.click(container.querySelector('[data-field-path="retry"] [data-role="number"]')!);

    expect(row.getAttribute("data-selected")).toBe("true");
  });

  test("不可写时：添加入口不给，写动作按钮禁用", () => {
    const { props } = bench(
      z.object({ tags: z.array(z.string()) }),
      { tags: ["x"] },
      { writable: false },
    );
    const { container } = render(<SchemaForm {...props} />);

    expect(container.querySelector('[data-line="close"] input')).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: zh.removeItem }).disabled,
    ).toBe(true);
  });

  test("添加入口的候选跟着输入过滤", () => {
    const { props } = bench(
      z.object({ models: z.dict(z.string()), note: z.string(), name: z.string() }),
      { models: {} },
    );
    render(<SchemaForm {...props} />);

    const add = screen.getByPlaceholderText(zh.addProperty);
    fireEvent.focus(add);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "note",
      "name",
    ]);

    fireEvent.change(add, { target: { value: "na" } });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["name"]);
  });

  test("编辑态只显示输入框：原值不再在它旁边画一遍", () => {
    const { props } = bench(z.object({ retry: z.number() }), { retry: 3 });
    const { container } = render(<SchemaForm {...props} />);

    fireEvent.click(valueOf(container, "retry"));

    expect(container.querySelectorAll("[data-tone]")).toHaveLength(0);
  });

  test("本页改过的字段：行上有高亮，hover 里是「撤回」，点它退回去", () => {
    const { props, calls } = bench(
      z.object({ retry: z.number() }),
      { retry: 3 },
      {
        fields: new Map([
          [
            JSON.stringify(["retry"]),
            { value: 4, text: undefined, invalid: undefined, overridden: true, staged: true },
          ],
        ]),
      },
    );
    const { container } = render(<SchemaForm {...props} />);

    const row = htmlOf(container, '[data-line="field"][data-field-path="retry"]');
    expect(row.getAttribute("data-dirty")).toBe("true");
    expect(row.getAttribute("data-overridden")).toBeNull();
    // 改过的字段名带标记：样式据此上强调色。
    expect(row.querySelector('[data-role="key"]')?.textContent).toBe("retry");
    fireEvent.click(screen.getByRole("button", { name: zh.revert }));

    expect(calls.revert).toHaveBeenCalledWith(["retry"]);
  });

  test("已存进用户层（没有本页草稿）的字段：另一种高亮，给的是「恢复默认」", () => {
    const { props } = bench(
      z.object({ retry: z.number() }),
      { retry: 3 },
      {
        fields: new Map([
          [
            JSON.stringify(["retry"]),
            { value: 3, text: undefined, invalid: undefined, overridden: true, staged: false },
          ],
        ]),
      },
    );
    const { container } = render(<SchemaForm {...props} />);

    const row = htmlOf(container, '[data-field-path="retry"]');
    expect(row.getAttribute("data-overridden")).toBe("true");
    expect(row.getAttribute("data-dirty")).toBeNull();
    expect(screen.getByRole("button", { name: zh.reset })).toBeTruthy();
  });

  test("必填字段没值时也占一行，而且直接是一个等着输入的位子", () => {
    const { props, calls } = bench(z.object({ host: z.string().required() }), {});
    const { container } = render(<SchemaForm {...props} />);

    expect(rowText(container)).toEqual(["{", "host:", "}"]);
    const input = inputOf(container, '[data-line="field"] input');
    expect(input.value).toBe("");

    fireEvent.change(input, { target: { value: "example.com" } });
    expect(calls.setText).toHaveBeenCalledWith(["host"], "example.com", expect.any(Function));
  });
});

// 真控制器 + 真渲染：编辑器那边的替身 face 断不出「加成之后行没出现」这类问题，所以这里两侧都用真的。
describe("与真控制器一起跑", () => {
  function live(
    schema: z,
    value: unknown,
    validate: (
      value: Record<string, unknown>,
    ) => { message: string; path: readonly string[] } | undefined = () => undefined,
  ) {
    const describeFace = fakeDescribe([
      describeViewOf(schema.toJSON()),
    ]);
    const scope = new ConfigFormInMemory({ value: sectionOf(value) });
    const controller = new SchemaFormController("row", {
      form: scope,
      describe: describeFace,
      rehydrate: (serialized) => new z(schemaJsonOf(serialized)),
      t,
      validate: (_schema, section) => (isRecord(section) ? validate(section) : undefined),
    });
    const state = () => controller.face().hooks.schemaForm.getSnapshot();
    const props = {
      ns: "row",
      face: controller.face(),
      t,
      resolveText,
      // 形参由 `satisfies` 的上下文给出（`fallback` 是节点）。
      renderSlotChain: (_key, _owner, opts) => opts?.fallback ?? null,
    } satisfies SchemaFormNeededProps;
    return { state, props, scope };
  }

  test("从候选加成：新行出现，而且直接是一个能打字的输入位", () => {
    const { state, props } = live(z.object({ host: z.string().required(), note: z.string() }), {
      host: "h",
    });
    const { container } = render(<SchemaForm {...props} />);

    fireEvent.focus(screen.getByPlaceholderText(zh.addProperty));
    fireEvent.click(screen.getByRole("menuitem", { name: "note" }));

    expect(state().walked.map((item) => item.path.join("."))).toContain("note");
    const input = inputOf(container, '[data-field-path="note"] input');
    expect(input).toBeTruthy();

    fireEvent.change(input, { target: { value: "hi" } });
    expect(state().fields.get(fieldKey(["note"]))?.value).toBe("hi");
    // 加进来之后它就不再是候选了。
    expect(state().addable.get(fieldKey([]))).toBeUndefined();
  });

  test("数组追加：新项出现且是输入位", () => {
    const { state, props } = live(z.object({ tags: z.array(z.string()) }), { tags: [] });
    const { container } = render(<SchemaForm {...props} />);

    const add = screen.getByPlaceholderText(zh.addItemPaste);
    fireEvent.change(add, { target: { value: "x" } });
    fireEvent.keyDown(add, { key: "Enter" });

    expect(state().walked.map((item) => item.path.join("."))).toContain("tags.0");
    expect(container.querySelector('[data-field-path="tags.0"] input')).toBeTruthy();
  });

  test("对象层敲了没声明的键名：不写，并说清这一层没有这个字段", () => {
    const { props, calls } = bench(z.object({ host: z.string().required(), note: z.string() }), {
      host: "h",
    });
    render(<SchemaForm {...props} />);

    const add = screen.getByPlaceholderText(zh.addProperty);
    fireEvent.change(add, { target: { value: "scheme" } });
    fireEvent.keyDown(add, { key: "Enter" });

    expect(calls.addKey).not.toHaveBeenCalled();
    expect(screen.getByText(zh.unknownProperty)).toBeTruthy();

    // 敲对了就加成，消息消失。
    fireEvent.change(add, { target: { value: "note" } });
    fireEvent.keyDown(add, { key: "Enter" });
    expect(calls.addKey).toHaveBeenCalledWith([], "note");
    expect(screen.queryByText(zh.unknownProperty)).toBeNull();
  });

  test("编辑态的确认与取消：确认收起（草稿留着），取消退回原值", () => {
    const { props, calls } = bench(z.object({ retry: z.number() }), { retry: 3 });
    const { container } = render(<SchemaForm {...props} />);

    fireEvent.click(valueOf(container, "retry"));
    const confirm = screen.getByRole("button", { name: zh.confirmEdit });
    // 图标要真的画出来（行底色上一个没有图形的按钮等于不存在）。
    expect(confirm.querySelector("svg")).toBeTruthy();
    expect(confirm.closest('[data-role="actions"]')?.getAttribute("data-editing")).toBe("true");
    fireEvent.click(confirm);
    expect(container.querySelector('[data-line="field"] input')).toBeNull();
    expect(calls.revert).not.toHaveBeenCalled();

    fireEvent.click(valueOf(container, "retry"));
    fireEvent.click(screen.getByRole("button", { name: zh.cancelEdit }));
    expect(calls.revert).toHaveBeenCalledWith(["retry"]);
    expect(container.querySelector('[data-line="field"] input')).toBeNull();
  });

  test("判别式 union：切到另一支后，标签行的那个触发显示新的一支", () => {
    const { state, props } = live(
      z.union([
        z.object({ type: z.const("sqlite"), path: z.string().required() }),
        z.object({ type: z.const("postgres"), connectionString: z.string().required() }),
      ]),
      { type: "sqlite", path: "/tmp/a.db" },
    );
    const { container } = render(<SchemaForm {...props} />);

    const trigger = (): HTMLElement =>
      htmlOf(container, '[data-field-path="type"] [data-role="variant"]');
    expect(trigger().textContent).toBe('"sqlite"');

    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("menuitem", { name: '"postgres"' }));

    expect(state().fields.get(fieldKey(["type"]))?.value).toBe("postgres");
    // 触发跟着草稿走（容器的读数与字段树必须是同一份）。
    expect(trigger().textContent).toBe('"postgres"');
    expect(container.querySelector('[data-field-path="connectionString"]')).toBeTruthy();
  });

  test("还没值的必填格子：取消先收起输入框，点值又能进来接着填", () => {
    const { props } = live(z.object({ host: z.string().required() }), {});
    const { container } = render(<SchemaForm {...props} />);
    const row = (): HTMLElement =>
      htmlOf(container, '[data-field-path="host"]');

    expect(row().querySelector("input")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: zh.cancelEdit }));

    expect(row().querySelector("input")).toBeNull();
    fireEvent.click(htmlOf(row(), "[data-tone]"));

    expect(row().querySelector("input")).toBeTruthy();
  });

  test("加成还没保存的那一项：取消后整项退回候选", () => {
    const { state, props } = live(z.object({ host: z.string().required(), note: z.string() }), {
      host: "h",
    });
    const { container } = render(<SchemaForm {...props} />);
    fireEvent.focus(screen.getByPlaceholderText(zh.addProperty));
    fireEvent.click(screen.getByRole("menuitem", { name: "note" }));
    expect(container.querySelector('[data-field-path="note"]')).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: zh.cancelEdit }));

    expect(container.querySelector('[data-field-path="note"]')).toBeNull();
    expect(
      state()
        .addable.get(fieldKey([]))
        ?.map((option) => option.key),
    ).toEqual(["note"]);
  });

  test("点候选时输入框的失焦不该吞掉这次点击", () => {
    const { props, calls } = bench(z.object({ host: z.string().required(), note: z.string() }), {
      host: "h",
    });
    render(<SchemaForm {...props} />);

    const add = screen.getByPlaceholderText(zh.addProperty);
    fireEvent.focus(add);
    // 真实浏览器里 pointerdown 先让输入框失焦；菜单若在这时收起，click 就没有落点了。
    fireEvent.blur(add);
    fireEvent.click(screen.getByRole("menuitem", { name: "note" }));

    expect(calls.addKey).toHaveBeenCalledWith([], "note");
  });

  test("放得下的文本不挂浮层：hover 也不出气泡，也没有原生 title", () => {
    const schema = z.object({ note: z.string().description("短说明") });
    const { props } = bench(schema, { note: "hi" });
    const { container } = render(<SchemaForm {...props} />);

    const comment = htmlOf(container, '[data-role="comment"]');
    const value = htmlOf(container, '[data-tone="string"]');
    // 内容宽 ≤ 可见宽：这两处没截断。
    sized(comment, { content: 36, visible: 584 });
    sized(value, { content: 48, visible: 487 });
    hover(comment);
    hover(value);

    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(comment.getAttribute("title")).toBeNull();
    expect(value.getAttribute("title")).toBeNull();
  });

  test("被截断的行内文本 hover 出全文：注释与值都给官方提示气泡", () => {
    const localized = localizedDescription({ zh: "很长的一段说明", en: "long" });
    const schema = z.object({ note: z.string().description(localized) });
    const { props } = bench(schema, { note: "一个很长的值" });
    const { container } = render(<SchemaForm {...props} />);

    const comment = htmlOf(container, '[data-role="comment"]');
    const value = htmlOf(container, '[data-tone="string"]');
    // 内容宽超过可见宽 = 行里正被 `ellipsis` 截断（浏览器里量到的读数是注释 894/584、值 893/487）。
    sized(comment, { content: 894, visible: 584 });
    sized(value, { content: 893, visible: 487 });

    // hover 的目标就是那两处被截断的元素本身：气泡里是它们的全文。
    hover(comment);
    expect(screen.getByRole("tooltip").textContent).toBe("很长的一段说明");
    expect(screen.getByRole("tooltip").style.visibility).toBe("visible");

    hover(value);
    expect(screen.getAllByRole("tooltip").at(-1)?.textContent).toBe('"一个很长的值"');

    fireEvent.pointerLeave(comment, { pointerType: "mouse" });
    fireEvent.pointerLeave(value, { pointerType: "mouse" });
    expect(screen.queryByRole("tooltip")).toBeNull();

    // 盒子变宽、放得下了：截断状态跟着这次 `ResizeObserver` 通知收回去，气泡不再给。
    sized(value, { content: 100, visible: 487 });
    hover(value);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  test("超长的值不会把这一行撑宽：值槽是可收缩的盒子，值自己截断", () => {
    const long = `postgres://user:pass@host:5432/db?sslmode=require&application_name=${"x".repeat(80)}`;
    const { props } = bench(z.object({ access: z.string() }), { access: long });
    const { container } = render(<SchemaForm {...props} />);

    const slot = htmlOf(container, '[data-role="value"]');
    const token = htmlOf(slot, "[data-tone]");
    // 收缩与截断的规则住在 `schema-form.module.css`（值槽 `flex: 0 1 auto` + `min-width: 0`，值自己
    // `overflow: hidden` + 省略号）——happy-dom 不做布局，所以这里认那两个类；真实布局由页面端到端看。
    expect(slot.className).toContain(css.valueSlot);
    expect(token.className).toContain(css.lineValue);
  });

  test("行内编辑按 schema 的类型解析：number 存下去是数字，不是字符串", () => {
    const { state, props } = live(z.object({ busyTimeout: z.natural().default(5000) }), {
      busyTimeout: 5000,
    });
    const { container } = render(<SchemaForm {...props} />);

    fireEvent.click(
      htmlOf(container, '[data-field-path="busyTimeout"] [data-tone]'),
    );
    const input = inputOf(container, '[data-field-path="busyTimeout"] input');
    fireEvent.change(input, { target: { value: "3000" } });

    expect(state().fields.get(fieldKey(["busyTimeout"]))?.value).toBe(3000);
  });

  test("整段校验挡下的保存：不发写，并在页面上说清楚", async () => {
    const { state, props, scope } = live(
      z.object({ busyTimeout: z.number().default(5000) }),
      { busyTimeout: 5000 },
      (section) =>
        section["busyTimeout"] === 2000
          ? undefined
          : { message: "busyTimeout 只接受 2000", path: ["busyTimeout"] },
    );
    const { container } = render(<SchemaForm {...props} />);

    fireEvent.click(
      htmlOf(container, '[data-field-path="busyTimeout"] [data-tone]'),
    );
    const input = inputOf(container, '[data-field-path="busyTimeout"] input');
    fireEvent.change(input, { target: { value: "3000" } });
    fireEvent.click(screen.getByRole("button", { name: zh.save }));
    await Promise.resolve();
    await Promise.resolve();

    expect(scope.writes).toEqual([]);
    expect(screen.getByRole("alert").textContent).toContain("没有保存");
    expect(state().violation?.message).toContain("只接受 2000");
    // 消息落在出错的那一行上，而不是只在底部。
    expect(state().invalidAt.get(fieldKey(["busyTimeout"]))).toContain("只接受 2000");
    expect(
      container.querySelector('[data-field-path="busyTimeout"] [data-role="body"]')?.textContent,
    ).toContain("只接受 2000");
  });

  test("行内的校验消息再长也压在行里：注释位自己收缩并截断，hover 给全文", async () => {
    const long =
      "busyTimeout 只接受 2000；这个值是装配期定下的探测超时，写别的数会让本地沙箱在建立连接池那一步反复重试，页面只能给到这里";
    const { props } = live(
      z.object({ busyTimeout: z.number().default(5000) }),
      { busyTimeout: 5000 },
      () => ({ message: long, path: ["busyTimeout"] }),
    );
    const { container } = render(<SchemaForm {...props} />);
    // 得先有一次草稿改动，保存才会走到整段校验那一关。
    fireEvent.click(
      htmlOf(container, '[data-field-path="busyTimeout"] [data-tone]'),
    );
    fireEvent.change(
      inputOf(container, '[data-field-path="busyTimeout"] input'),
      { target: { value: "3000" } },
    );
    fireEvent.click(screen.getByRole("button", { name: zh.save }));
    await Promise.resolve();
    await Promise.resolve();

    // 行有问题时注释位装的就是这条消息：它与值槽同一套契约——可收缩、自己截断，不把整行撑出去。
    const invalid = htmlOf(container, '[data-role="comment"]');
    expect(invalid.textContent).toContain(long);
    // 与值槽同一套契约（可收缩、自己截断）住在 `schema-form.module.css` 的 `.lineInvalid` 里。
    expect(invalid.className).toContain(css.lineInvalid);

    // 这条消息在行里是截断的（浏览器里量到 757/584）：hover 才给全文。
    sized(invalid, { content: 757, visible: 584 });
    hover(invalid);
    expect(screen.getByRole("tooltip").textContent).toBe(long);
  });

  test("成员的值本身是容器时也能移除（字典键删掉一整项、数组项同理）", () => {
    const map = bench(z.object({ models: z.dict(z.object({ provider: z.string() })) }), {
      models: { chat: { provider: "m" } },
    });
    const first = render(<SchemaForm {...map.props} />);
    // 那一项开在 `chat: {` 这一行上：移除按钮必须跟着它，而不是只挂在叶子字段行。
    fireEvent.click(screen.getAllByRole("button", { name: zh.removeItem })[0]!);
    expect(map.calls.removeKey).toHaveBeenCalledWith(["models"], "chat");
    first.unmount();

    const list = bench(z.object({ items: z.array(z.object({ id: z.string() })) }), {
      items: [{ id: "a" }],
    });
    render(<SchemaForm {...list.props} />);
    fireEvent.click(screen.getAllByRole("button", { name: zh.removeItem })[0]!);
    expect(list.calls.removeItem).toHaveBeenCalledWith(["items"], 0);
  });

  test("移除字典的一整项：值从读数里消失，退回可添加项", () => {
    const { state, props, scope } = live(
      z.object({ models: z.dict(z.object({ provider: z.string() })) }),
      { models: { chat: { provider: "m" } } },
    );
    render(<SchemaForm {...props} />);

    fireEvent.click(screen.getByRole("button", { name: zh.removeItem }));

    expect(state().walked.map((item) => item.path.join("."))).not.toContain("models.chat");
    expect(scope.writes).toEqual([]);
  });

  test("加成对象后它的字段直接摆出来：每个字段都是能填的位子", () => {
    const { state, props } = live(
      z.object({
        host: z.string().required(),
        cfg: z.object({
          provider: z.string().role("select", { source: "llm-providers" }),
          model: z.string(),
        }),
      }),
      { host: "h" },
    );
    const { container } = render(<SchemaForm {...props} />);

    fireEvent.focus(screen.getByPlaceholderText(zh.addProperty));
    fireEvent.click(screen.getByRole("menuitem", { name: "cfg" }));

    const paths = state().walked.map((item) => item.path.join("."));
    expect(paths).toContain("cfg");
    expect(paths).toContain("cfg.provider");
    expect(paths).toContain("cfg.model");
    // provider 没有注册那个具名源时退回文本输入，但位子必须在。
    expect(container.querySelector('[data-field-path="cfg.provider"] input')).toBeTruthy();
    expect(container.querySelector('[data-field-path="cfg.model"] input')).toBeTruthy();
  });
});