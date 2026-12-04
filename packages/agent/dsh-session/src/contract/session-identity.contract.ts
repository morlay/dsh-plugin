// 会话身份的**品牌词汇**：三个品牌类型、它们的铸造函数，与格式版本常量。
//
// 为什么自声明而不是从上游转出：契约面两端共用，一条上游值边就把上游运行时拖进引它的每个消费方
// （含浏览器半，判据 A / B）。形态是「品牌类型（`import type`）+ 类型谓词 + 同名铸造函数 + `Equal` 守卫」：
// 谓词只返回 boolean（不带任何断言），铸造函数判过之后 TS 已经收窄，`return value` 不需要 `as`。
//
// home 在契约面而不是 `./endpoint`：`/contract` 与 `/endpoint` 两个出口都转出这些名字，消费方零改动；
// `endpoint → contract` 是面矩阵允许的那条边。
import type { AssertTrue } from "@morlay/zephyr-app/client";

/** 严格相等（`Equal<A, B>` 为 `true` 当且仅当两边类型完全一致）。 */
type Equal<Left, Right> = (<T>() => T extends Left ? 1 : 2) extends <T>() => T extends Right ? 1 : 2
  ? true
  : false;

/** 会话身份：品牌字符串（上游 `Branded<'SessionId'>`）。 */
export type SessionId = import("@deepseek-ai/dsh-session").SessionId;

/** 事件序号：品牌数字（上游 `BrandedNumber<'SessionSeq'>`，从 0 起的日志坐标）。 */
export type SessionSeq = import("@deepseek-ai/dsh-session").SessionSeq;

/** 种子前缀长度：品牌数字（上游 `BrandedNumber<'SessionLogOffset'>`）。 */
export type SessionLogOffset = import("@deepseek-ai/dsh-session").SessionLogOffset;

/**
 * 判据：值是不是一个会话身份。
 *
 * 上游的铸造是**恒等**（`brandString`：品牌只活在类型层），所以可判的只有载体类型。
 * @param value - 任意值。
 * @returns 是不是字符串。
 */
export function isSessionId(value: unknown): value is SessionId {
  return typeof value === "string";
}

/**
 * 判据：值能不能当事件序号（非负安全整数，与上游同名铸造函数的约束一致）。
 * @param value - 任意值。
 * @returns 是不是非负安全整数。
 */
export function isSessionSeq(value: unknown): value is SessionSeq {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * 判据：值能不能当种子前缀长度（非负安全整数，同 {@link isSessionSeq} 的约束）。
 * @param value - 任意值。
 * @returns 是不是非负安全整数。
 */
export function isSessionLogOffset(value: unknown): value is SessionLogOffset {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * 铸造一个会话身份（品牌铸造：恒等 + 一次载体判据，不改值）。
 * @param id - wire 上的裸字符串。
 * @returns 同一个字符串，带上品牌。
 * @throws 它不是字符串。
 */
export function SessionId(id: string): SessionId {
  if (!isSessionId(id)) throw new TypeError("[dsh-session] SessionId 要一个字符串");
  return id;
}

/**
 * 铸造一个事件序号（0 起的日志坐标）。
 * @param value - 序号。
 * @returns 同一个数字，带上品牌。
 * @throws 它不是非负安全整数（与上游同一句话、同一个判据）。
 */
export function SessionSeq(value: number): SessionSeq {
  if (!isSessionSeq(value)) {
    throw new TypeError(`SessionSeq must be a non-negative safe integer, got ${String(value)}`);
  }
  return value;
}

/**
 * 铸造一个种子前缀长度。
 * @param value - 长度。
 * @returns 同一个数字，带上品牌。
 * @throws 它不是非负安全整数（与上游同一句话、同一个判据）。
 */
export function SessionLogOffset(value: number): SessionLogOffset {
  if (!isSessionLogOffset(value)) {
    throw new TypeError(`SessionLogOffset must be a non-negative safe integer, got ${String(value)}`);
  }
  return value;
}

/** 会话格式版本号：读出旧日志时按它判断要不要迁移。 */
export const SESSION_FORMAT_VERSION = 4;

// 类型对齐守卫：上游改了签名 / 品牌 / 版本号就在编译期红。用 `typeof import(…)` 取上游那个值的类型——
// 这是**纯类型**写法，不建运行期绑定（`import type` 取不到值的 `typeof`）。
type _SessionIdAligned = AssertTrue<
  Equal<typeof SessionId, typeof import("@deepseek-ai/dsh-session")["SessionId"]>
>;
type _SessionSeqAligned = AssertTrue<
  Equal<typeof SessionSeq, typeof import("@deepseek-ai/dsh-session")["SessionSeq"]>
>;
type _SessionLogOffsetAligned = AssertTrue<
  Equal<typeof SessionLogOffset, typeof import("@deepseek-ai/dsh-session")["SessionLogOffset"]>
>;
type _SessionFormatVersionAligned = AssertTrue<
  Equal<typeof SESSION_FORMAT_VERSION, typeof import("@deepseek-ai/dsh-session")["SESSION_FORMAT_VERSION"]>
>;
