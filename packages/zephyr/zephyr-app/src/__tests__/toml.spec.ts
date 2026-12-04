/**
 * TOML 通用面的判据：**编码规则只有一份**，三个消费方（dsh-setting / session-mode /
 * configurable-sandbox）共用。这里钉四类：null 哨兵、多行保真、坏文本口径、嵌套与数组往返。
 */
import { describe, expect, test } from "@morlay/zephyr/testing";
import { isRecord, recordOf } from "../client/shape.ts";
import { parseToml, stringifyToml } from "../toml.ts";

/**
 * 深比较：smol-toml 会把「表」写在「标量键」之前（`{a:{…},list:[…]}` 读回 `{list:[…],a:{…}}`），
 * 键序变化不是语义差异——**不能用 `JSON.stringify` 相等当判据**，否则下一个人会以为哨兵坏了。
 * @param a - 左值。
 * @param b - 右值。
 * @returns 结构相等。
 */
function sameShape(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date || b instanceof Date) return String(a) === String(b);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameShape(item, b[index]));
  }
  // 两张表（`Date` 已经在上一条处理掉）：按 key 逐个比。
  if (!isRecord(a) || !isRecord(b)) return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => sameShape(a[k], b[k]));
}

/** 写→读一遍。 */
function roundTrip(value: Record<string, unknown>): unknown {
  return parseToml(stringifyToml(value));
}

/**
 * 读回的一份文档 → 它的某一格（读外部形状走判据，不写断言）。
 * @param value - 读回的值。
 * @param key - 键名。
 * @returns 该格收成表。
 */
function tableAt(value: unknown, key: string): Record<string, unknown> {
  return recordOf(recordOf(value, "读回的文档")[key], `读回文档的 ${key}`);
}

/** 哨兵在文本里的形状：`"$zephyr:null" = true`。 */
const NULL_SENTINEL_TEXT = String.raw`"$zephyr:null" = true`;

/** 多行串的标记。 */
const MULTILINE_MARK = String.raw`"""`;

describe("null 的显式编码（不可逆的格式决定）", () => {
  test("对象里的 null 写成哨兵表，读回是 null（不是消失）", () => {
    const doc = { reasoningEfforts: { off: null, low: "low", high: "high" } };
    const text = stringifyToml(doc);
    expect(text).toContain(NULL_SENTINEL_TEXT);
    const efforts = tableAt(roundTrip(doc), "reasoningEfforts");
    expect(efforts["off"], "null 必须读回 null，不能变成「这一档没声明」").toBeNull();
    expect(efforts["low"]).toBe("low");
    expect(sameShape(roundTrip(doc), doc), "整份往返不变").toBe(true);
  });

  test("数组里的 null 也能编码（smol-toml 原生会抛）", () => {
    const doc = { list: [null, 1, "x"] };
    expect(sameShape(roundTrip(doc), doc)).toBe(true);
  });

  test("深层的 null 也往返", () => {
    const doc = { a: { b: { c: null } } };
    expect(sameShape(roundTrip(doc), doc)).toBe(true);
  });

  test("对象里的 undefined 不折（键不存在，与 smol-toml 一致）", () => {
    const doc = { a: undefined, b: 1 };
    const back = recordOf(roundTrip(doc), "读回的文档");
    expect("a" in back, "undefined = 键不存在").toBe(false);
    expect(back["b"]).toBe(1);
  });

  test("数组里的 undefined 响亮失败并点名字段路径", () => {
    expect(() => stringifyToml({ a: [1, undefined] })).toThrow(/a\.1/u);
    expect(() => stringifyToml({ a: [1, undefined] })).toThrow(/undefined/u);
  });

  test("用户写的多键表不被误还原（只认恰好一个哨兵键）", () => {
    const text = "a = { " + NULL_SENTINEL_TEXT + ", other = 1 }\n";
    expect(tableAt(parseToml(text), "a"), "多键是用户数据，不还原").toEqual({
      "$zephyr:null": true,
      other: 1,
    });
  });
});

describe("多行字符串（人可读，不是「不加就会读错」）", () => {
  test("含换行的值写成三引号多行，读回逐字不变", () => {
    const value = "l1\nl2";
    const text = stringifyToml({ a: value });
    expect(text, "含换行的值应当展开成多行").toContain(MULTILINE_MARK);
    expect(parseToml(text)["a"], "多行只是写法，读回逐字不变").toBe(value);
  });

  test("含引号、反斜杠、中文、首尾空行、三引号 → 逐字往返", () => {
    const values = [
      'say "hi"\nthen',
      "C:\\path\nnext",
      "第一行\n第二行",
      "\nabc",
      'x"""y\nz',
      'end"\n',
    ];
    for (const value of values) {
      expect(parseToml(stringifyToml({ a: value }))["a"], value).toBe(value);
    }
  });

  test("控制字符退回单行转义（basic 多行里 parse 会抛）", () => {
    const value = "a\u0001b";
    const text = stringifyToml({ a: value });
    expect(text, "含控制字符时不展开多行").not.toContain(MULTILINE_MARK);
    expect(parseToml(text)["a"]).toBe(value);
  });

  test("不带换行的值保持单行（没有多行的收益）", () => {
    const text = stringifyToml({ a: "plain" });
    expect(text.trim()).toBe('a = "plain"');
  });
});

describe("坏文本 / 空文本的口径", () => {
  test("非法 TOML 如实抛（吞不吞是调用方的口径，不是格式层的）", () => {
    expect(() => parseToml("a = = 1")).toThrow();
  });

  test("空文本是空对象（缺文件时调用方传空串即可）", () => {
    expect(parseToml("")).toEqual({});
  });
});

describe("嵌套与数组往返", () => {
  test("多层表 + 数组 + 内联表 + 日期", () => {
    const doc = {
      provider: { name: "amr", models: [{ id: "m1", levels: ["off", "low"] }] },
      flag: true,
      num: 42,
      when: new Date(0),
    };
    expect(sameShape(roundTrip(doc), doc)).toBe(true);
  });

  test("空对象与空数组都往返", () => {
    const doc = { t: {}, list: [] };
    expect(sameShape(roundTrip(doc), doc)).toBe(true);
  });
});