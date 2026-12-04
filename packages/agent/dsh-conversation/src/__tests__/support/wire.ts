// wire 上的值是 `unknown`：测试要读的字段一律「判过再取」，不写断言。
//
// 为什么收在这里：`gateway.invoke` / 流帧 / HTTP 响应体都只声明到 `unknown`，而用例要断言的是
// **业务事实**（某个 id、某个列表）。每个 spec 各写一次 `as { … }` 就等于各自猜一遍形状，
// 猜错的表现是 `undefined` 顺着断言流进期望值。

/**
 * 判一张普通表（非 `null`、非数组）。
 * @param value - 待判的值。
 * @returns 是不是「字符串键 → 值」的表。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 把任意值当表读（不是表给 `undefined`）。
 * @param value - 待读的值。
 * @returns 那张表，或 `undefined`。
 */
export function recordOf(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

/**
 * 读一个字符串字段。
 * @param value - 待读的值。
 * @param key - 字段名。
 * @returns 字段值；没有或类型不对时 `undefined`。
 */
export function stringFieldOf(value: unknown, key: string): string | undefined {
  if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
  const field: unknown = Reflect.get(value, key);
  return typeof field === "string" ? field : undefined;
}

/**
 * 读一个数组字段。
 * @param value - 待读的值。
 * @param key - 字段名。
 * @returns 那个数组；没有或不是数组时 `undefined`。
 */
export function arrayFieldOf(value: unknown, key: string): readonly unknown[] | undefined {
  if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
  const field: unknown = Reflect.get(value, key);
  return Array.isArray(field) ? field : undefined;
}
/**
 * 读一个布尔字段。
 * @param value - 待读的值。
 * @param key - 字段名。
 * @returns 字段值；没有或类型不对时 `undefined`。
 */
export function booleanFieldOf(value: unknown, key: string): boolean | undefined {
  if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
  const field: unknown = Reflect.get(value, key);
  return typeof field === "boolean" ? field : undefined;
}

/**
 * 取一份传输载荷里的 `args`（上游 `RemoteTransport` 的形状是 `{ args }`）。
 * @param payload - 传输面交过来的载荷。
 * @returns 命名参数表。
 * @throws 载荷没有 `args` 时（形状不对是传输替身写错了，不是被测代码的问题）。
 */
export function argsOf(payload: object): Readonly<Record<string, unknown>> {
  const args = recordOf(Reflect.get(payload, "args"));
  if (args === undefined) throw new Error("传输载荷缺 `args`：上游 RemoteTransport 的形状是 `{ args }`");
  return args;
}

/**
 * 读一个对象字段。
 * @param value - 待读的值。
 * @param key - 字段名。
 * @returns 那张表；没有或不是表时 `undefined`。
 */
export function recordFieldOf(value: unknown, key: string): Record<string, unknown> | undefined {
  if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
  return recordOf(Reflect.get(value, key));
}

