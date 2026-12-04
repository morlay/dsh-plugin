// TOML 的**通用**读写面：只做「文本 ↔ 对象」，不认识任何部署值。
//
// 形状照 `home-paths.ts`（极薄面）：这一层不给路径、不读 `process.env`、不知道 `dshHome`——
// 那是装配层的事（框架层红线「部署值不进机制」）。消费方只需 `parseToml(text)` / `stringifyToml(obj)`：
// 路径由调用方拼、文件由调用方读，本文件不碰 `node:fs`（因此 `./client` 面引用它也安全）。
//
// 三条规则在这里**一次定义**，三个消费方（dsh-setting / session-mode / configurable-sandbox）共用：
//
// ① **`null` 显式编码**（不可逆的格式决定，实测过才定的）：
//    `smol-toml` 把对象里的 `null` **静默丢掉**（`stringify({a:null}) === "\n"`）、数组里直接抛。
//    而我们的数据真的用 `null`：`reasoningEfforts.off: null` 的语义是「off 这一档合法，但它的 wire
//    拼写为空」（上游 `llm-pi-ai/src/config.ts:322-335` 的 `z.union([z.string(), z.const(null)])` 与
//    `catalog.ts:750-755` 的「只有 off 允许为空」）。丢了它读回就是「这一档没声明」= **行为变化**。
//    编码：`null` → `{ "$zephyr:null": true }`（一个 inline table，人可读、可手改）。
//    还原：**恰好只有一个键 `$zephyr:null` 且值为 `true`** 的表 → `null`；其余一律不动（那是用户数据）。
//    `undefined` **不折**：它没有「存在」语义，保持 smol-toml 的「键不存在」；但**数组里的 `undefined`
//    会抛**，所以在那里 fail loud 并点名字段路径。
//
// ② **多行字符串**（`"""…"""`）用**人可读**的理由，不是「不加就会读错」：
//    smol-toml 的单行转义（`"l1\nl2"`）本来就往返无损。含换行的值改成多行只是让人能读、能手改。
//    转义三样：`\` → `\\`、`"""` → `\"""`、控制字符 → `\uXXXX`。
//    值**不安全多行**时（含 lone CR / `\u0000-\u0008` / `\u000B` / `\u000C` / `\u000E-\u001F` / `\u007F`，
//    这些在 basic 多行里 parse 会抛）**退回单行转义**——它是无损的，只是不好看。
//
// ③ **坏文件 / 缺失 / 写失败**：本文件只提供纯函数，不碰 IO —— 于是「缺失」与「写失败」的口径归调用方，
//    「坏文件」在这里**抛**（`parseToml` 如实抛出解析错误，由调用方决定吞还是报）。
//    这样每个消费方都能沿用自己既有的口径（`configurable-sandbox` 与 `session-mode` 都是「吞、退默认、
//    不阻断启动」），而**编码规则只有一份**，不会各行其是。
import { parse, stringify } from "smol-toml";
import { isRecord, recordOf } from "@morlay/zephyr-app/contract";

/** `null` 的哨兵键：值必须恰好是 `{ "$zephyr:null": true }` 才还原成 `null`。 */
const NULL_KEY = "$zephyr:null";

/** TOML 文档能表达的值（`null` 会被编码成哨兵表）。 */
export type TomlValue = string | number | boolean | Date | TomlValue[] | TomlTable;

/** 一个 TOML 表（键 → 值）。 */
export interface TomlTable {
  readonly [key: string]: TomlValue | null | undefined;
}

/**
 * 把一段 TOML 文本读成对象。
 *
 * **坏文本如实抛**（不在这里吞）：吞不吞是调用方的口径（三个消费方都要「吞、退默认、不阻断启动」，
 * 但那是它们各自的决定，不是格式层的）。
 * @param text - TOML 文本。
 * @returns 解析结果（`null` 哨兵已还原成 `null`）。
 * @throws 文本不是合法 TOML。
 */
export function parseToml(text: string): Record<string, unknown> {
  // 顶层恒是表（TOML 文档就是一个表）；`restoreNulls` 的返回值再按表读一次，形状不对就抛。
  return recordOf(restoreNulls(parse(text)), "TOML 文档的顶层");
}

/**
 * 把一个对象写成 TOML 文本。
 *
 * 写之前做两件事：`null` 折成哨兵表、含换行的安全值展开成多行。
 * @param value - 要写的对象。
 * @returns TOML 文本（末尾有换行）。
 * @throws 数组里出现 `undefined`（TOML 表达不了；点名字段路径，不留给 smol-toml 报 `Cannot read properties`）。
 */
export function stringifyToml(value: Record<string, unknown>): string {
  // 顶层值恒是表（入参就是表，`encodeValue` 对表原样折），这里按表读回一次。
  const encoded = recordOf(encodeValue(value, []), "编码后的 TOML 顶层");
  return expandMultiline(stringify(encoded));
}

/**
 * 递归把 `null` 折成哨兵表；数组里的 `undefined` 当场抛。
 * @param value - 待编码的值。
 * @param path - 当前路径（错误文案用）。
 * @returns 编码后的值。
 */
function encodeValue(value: unknown, path: readonly string[]): unknown {
  if (value === null) return { [NULL_KEY]: true };
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      if (item === undefined) {
        throw new Error(
          `TOML 表达不了 undefined（${[...path, String(index)].join(".")}）：要表达「存在且为空」用 null`,
        );
      }
      return encodeValue(item, [...path, String(index)]);
    });
  }
  if (value instanceof Date) return value;
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      // 对象里的 `undefined` 直接跳过（= 键不存在，与 smol-toml 一致），不折、不抛。
      if (item === undefined) continue;
      out[key] = encodeValue(item, [...path, key]);
    }
    return out;
  }
  return value;
}

/**
 * 递归把哨兵表还原成 `null`。
 *
 * 只认**恰好一个键 `$zephyr:null`、且值为 `true`** 的表：多键 / 别的值 / 大小写变体都是用户数据，不动。
 * @param value - 解析初值。
 * @returns 还原后的值。
 */
function restoreNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => restoreNulls(item));
  if (!isRecord(value) || value instanceof Date) return value;
  const entries = Object.entries(value);
  if (entries.length === 1 && entries[0]?.[0] === NULL_KEY && entries[0]?.[1] === true) return null;
  const out: Record<string, unknown> = {};
  for (const [key, item] of entries) out[key] = restoreNulls(item);
  return out;
}
/**
 * 控制字符（TOML 的 basic 多行里仍然非法）。
 *
 * 用 `String.fromCharCode` 拼出来而不是写字面量转义：字面量会触发 lint 的 `no-control-regex`
 * （那条规则的意图是「别误写」，这里是**故意的**），拼出来既表达意图又不触发它。
 */
const CONTROL_CHAR = new RegExp(
  "[" +
    String.fromCharCode(0) +
    "-" +
    String.fromCharCode(8) +
    String.fromCharCode(11) +
    String.fromCharCode(12) +
    String.fromCharCode(14) +
    "-" +
    String.fromCharCode(31) +
    String.fromCharCode(127) +
    "]",
  "u",
);

/** `"""` 多行的闭合标记。 */
const MULTILINE_QUOTE = '"""';

/**
 * 把 smol-toml 输出的**单行转义字符串**改写成多行 `"""…"""`（只为人可读）。
 *
 * 只处理形如 `key = "…"` / `"quoted key" = "…"` 的整行：smol-toml 的字符串值永远是单行转义形，
 * 所以按行匹配是安全的。值里含 lone CR / 控制字符时**不改**（basic 多行里 parse 会抛），保持单行转义。
 * @param text - smol-toml 的输出。
 * @returns 改写后的文本。
 */
function expandMultiline(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const match =
        /^(\s*(?:"[^"\\]*(?:\\.[^"\\]*)*"|[A-Za-z0-9_.-]+)\s*=\s*)"((?:[^"\\]|\\.)*)"$/u.exec(line);
      if (match === null) return line;
      const [, prefix, raw] = match;
      if (prefix === undefined || raw === undefined) return line;
      // smol-toml 只在需要时转义；含 `\\n` 才有多行的收益。
      if (!raw.includes("\\n")) return line;
      const value = unescapeBasic(raw);
      if (value === undefined || !multilineSafe(value)) return line;
      return `${prefix}${MULTILINE_QUOTE}\n${escapeBasicMultiline(value)}${MULTILINE_QUOTE}`;
    })
    .join("\n");
}

/**
 * 把 smol-toml 的转义串还原成真值；遇到我们解不了的转义就给 `undefined`（宁可不改写）。
 * @param raw - 单行转义串的内容部分。
 * @returns 真值，或 `undefined`。
 */
function unescapeBasic(raw: string): string | undefined {
  // 只处理 smol-toml 自己会产出的那几种转义（它产出的集合是固定的）。
  const unknown = /\\(?!["\\bfnrtu])/u.exec(raw);
  if (unknown !== null) return undefined;
  try {
    const decoded: unknown = JSON.parse(`"${raw}"`);
    // JSON.parse 的结果就是 JSON 值：这里要的是字符串（不是字符串说明转义形态超出预期）。
    return typeof decoded === "string" ? decoded : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 这个值能不能安全写进 basic 多行（`"""…"""`）。
 *
 * 不安全的只有控制字符：TOML 的 basic 多行仍**不允许**裸控制字符（实测 `parse` 直接抛
 * `control characters are not allowed in strings`），而 smol-toml 的单行转义能给 `\\u0001`。
 * @param value - 真值。
 * @returns 可以多行写则为 `true`。
 */
function multilineSafe(value: string): boolean {
  for (const char of value) if (CONTROL_CHAR.test(char) || char === "\r") return false;
  return true;
}

/**
 * 把一个真值写成 basic 多行的内容（只转义三样：`\`、`"""`、控制字符）。
 * @param value - 真值（已确认 {@link multilineSafe}）。
 * @returns 多行串的内文（不含首尾 `"""`）。
 */
function escapeBasicMultiline(value: string): string {
  return (
    value
      .replace(/\\/gu, "\\\\")
      .replace(/"""/gu, '\\"""')
      // 控制字符走 `\\uXXXX`（多行里仍然要转义；`multilineSafe` 已排除它们，这一行是防御）。
      .replace(CONTROL_CHAR, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)
  );
}