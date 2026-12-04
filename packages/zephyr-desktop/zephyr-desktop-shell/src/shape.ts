// 外部形状的**读口**：IPC 参数、`require` 到的模块、`process` 上的 Electron 面、用户 config——
// 这些值都没有静态类型，一律经这里取值并校验（本包的 `no-unsafe-type-assertion` 全靠它）。
//
// 与 `zephyr` / `zephyr-app` / `zephyr-dev` 里那份同名模块同一口径。

/** 值是不是可按 key 读的对象（`null` 之外的对象，函数也算）。 */
export function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/**
 * 判据：值是不是一张表。
 * @param value - 任意值。
 * @returns 是不是表。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 取一张表；不是表就抛（带调用方给的信息）。
 * @param value - 任意值。
 * @param what - 出错文案里的「这是什么」。
 * @returns 同一张表。
 * @throws 值不是表。
 */
export function recordOf(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${what} 不是表（拿到 ${typeof value}）`);
  return value;
}

/**
 * 读一个属性 / symbol 键。
 * @param holder - 任意值。
 * @param key - 键。
 * @returns 读到的值，或 `undefined`。
 */
export function propertyOf(holder: unknown, key: PropertyKey): unknown {
  return isObjectLike(holder) ? Reflect.get(holder, key) : undefined;
}

/**
 * 读一个值上的字符串成员（类型不对当没有）。
 * @param holder - 任意值。
 * @param key - 成员名。
 * @returns 字符串，或 `undefined`。
 */
export function stringOf(holder: unknown, key: PropertyKey): string | undefined {
  const value = propertyOf(holder, key);
  return typeof value === "string" ? value : undefined;
}

/**
 * 读一个值上的数字成员（类型不对当没有）。
 * @param holder - 任意值。
 * @param key - 成员名。
 * @returns 数字，或 `undefined`。
 */
export function numberOf(holder: unknown, key: PropertyKey): number | undefined {
  const value = propertyOf(holder, key);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * 读一个值上的函数成员（`this` 绑回 holder）。
 * @param holder - 任意值。
 * @param key - 成员名。
 * @returns 调用口，或 `undefined`。
 */
export function callableOf(
  holder: unknown,
  key: PropertyKey,
): ((...args: readonly unknown[]) => unknown) | undefined {
  const target = propertyOf(holder, key);
  if (typeof target !== "function") return undefined;
  return (...args: readonly unknown[]): unknown => Reflect.apply(target, holder, args);
}

/**
 * 一段文案里带什么名字（错误文案里的「哪一格」）。
 * @param what - 上下文（方法名 / 通道名）。
 * @param index - 参数下标。
 * @returns 出错文案的前缀。
 */
function argLabel(what: string, index: number): string {
  return `${what} 的第 ${index + 1} 个参数`;
}

/**
 * 取一个字符串参数；不是字符串就抛（IPC 入参没有静态类型）。
 * @param args - IPC 参数。
 * @param index - 下标。
 * @param what - 出错文案里的方法名。
 * @returns 字符串。
 * @throws 该位置不是字符串。
 */
export function stringArgOf(args: readonly unknown[], index: number, what: string): string {
  const value = args[index];
  if (typeof value !== "string") {
    throw new TypeError(`${argLabel(what, index)} 应该是字符串（拿到 ${typeof value}）`);
  }
  return value;
}

/**
 * 取一个表参数；不是表就抛。
 * @param args - IPC 参数。
 * @param index - 下标。
 * @param what - 出错文案里的方法名。
 * @returns 表。
 * @throws 该位置不是表。
 */
export function recordArgOf(
  args: readonly unknown[],
  index: number,
  what: string,
): Record<string, unknown> {
  const value = args[index];
  if (!isRecord(value)) {
    throw new TypeError(`${argLabel(what, index)} 应该是对象（拿到 ${typeof value}）`);
  }
  return value;
}

/**
 * 判据：值是不是 `[a, b]` 两项元组中的某一项。
 * @param value - 数组的一项。
 * @param index - 要取哪一格。
 * @returns 是不是够长。
 */
export function tupleAt(value: unknown, index: number): boolean {
  return Array.isArray(value) && value.length > index;
}

/**
 * 一段 JSON 文本 → 表（解析不了就抛：调用点自己决定是否兜底）。
 * @param text - JSON 文本。
 * @param what - 出错文案里的「这是哪个文件」。
 * @returns 解析出来的表。
 * @throws 不是合法 JSON，或根不是表。
 */
export function jsonRecordOf(text: string, what: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new TypeError(`${what} 不是合法 JSON：${messageOf(error)}`, { cause: error });
  }
  return recordOf(parsed, what);
}

/**
 * `catch` 到的值 → `Error`（不是 `Error` 就包一层）。
 * @param value - `catch` 到的值。
 * @returns 一个 `Error`。
 */
export function errorOf(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * 一个值得人读文案（`Error` 取 `message`，其余 `String(...)`）。
 * @param value - 任意值。
 * @returns 文案。
 */
export function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
