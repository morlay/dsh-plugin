// wire 结果的解包与字段读取（spec 之间共用一份，别各抄一遍）。
//
// 上游业务方法的 result schema 都是裸对象，`RemoteResult` 是 **gateway 层统一包的**；我们的端点行
// （`asRemoteResult`）与客户端（生成面）必须成对：那边包、这边解。spec 也要按同一口径读。
//
// 读到的值是 `unknown`：**逐字段判过再取**（`stringFieldOf` / `arrayFieldOf` …），不在调用点写 `as`。

/**
 * 判一张普通表（非 `null`、非数组）。
 * @param value - 待判的值。
 * @returns 是不是「字符串键 → 值」的表。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 从 wire 取业务值。**两种口径都要认**：
 *
 * - 自研端点（`asRemoteResult`）包成 `{ ok: true, value }`；
 * - 上游 `typertGateway` 分派的 `@Remote` 方法返回**裸值**（`{ accepted: true }`、`{ items }`…）。
 *
 * 只认包装的话，上游那一半的断言会一律读到 `undefined`——实测过：`session/prompt` 明明返回了
 * `{ accepted: true }`，spec 却报 `expected undefined`。
 * @param result - `handlers.invoke(...)` / `gateway.invoke(...)` 的返回值。
 * @returns 业务值（`unknown`，由调用方按字段收窄）；`ok: false` 或形状不对回 `undefined`。
 */
export function unwrapValue(result: unknown): unknown {
  // 裸值可能是标量（`canOpenWorkspacePath` 的 boolean）、数组（`fileReferences/list`）或对象：
  // 后两者都没有 `ok` 这一格，原样交出。
  if (typeof result !== "object" || result === null) return result;
  if (Array.isArray(result)) return result;
  if (!Object.hasOwn(result, "ok")) return result;
  if (Reflect.get(result, "ok") !== true) return undefined;
  return Object.hasOwn(result, "value") ? Reflect.get(result, "value") : undefined;
}

/**
 * 把任意值当数组读（不是数组时给空数组）。
 *
 * 有些上游 `@Remote` 方法的返回值**本身就是数组**（`fileReferences/list` 这类），没有字段可读；
 * 断言前一律过这一层，免得调用点写 `?? []` 之前先得收窄一次。
 * @param value - 待读的值。
 * @returns 数组（不是数组时为空）。
 */
export function arrayOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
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
 * 读一个对象字段。
 * @param value - 待读的值。
 * @param key - 字段名。
 * @returns 那张表；没有或不是表时 `undefined`。
 */
export function recordFieldOf(value: unknown, key: string): Record<string, unknown> | undefined {
  if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
  const field: unknown = Reflect.get(value, key);
  return isRecord(field) ? field : undefined;
}

/**
 * 取 wire 的失败码。
 * @param result - `handlers.invoke(...)` 的返回值。
 * @returns `ok: false` 时 `error.code`；否则 `undefined`。
 */
export function errorCodeOf(result: unknown): string | undefined {
  if (!isRecord(result) || Reflect.get(result, "ok") !== false) return undefined;
  return stringFieldOf(recordFieldOf(result, "error"), "code");
}

/**
 * 取 wire 失败面上的 `error.message`（形状不对或没有时 `undefined`）。
 * @param result - `handlers.invoke(...)` 的返回值。
 * @returns 失败消息。
 */
export function errorMessageOf(result: unknown): string | undefined {
  return stringFieldOf(recordFieldOf(result, "error"), "message");
}
