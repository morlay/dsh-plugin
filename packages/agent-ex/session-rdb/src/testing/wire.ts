// wire 结果的判据：`RemoteResultWire<T>` 是**上游 wire 上的形状**（`{ ok: true, value }` / `{ ok: false, error }`），
// 测试从 `handlers.invoke(...)` 拿回来的是 `unknown`。要读 `value` / `error` 只能先判形状——
// 断言成 `RemoteResultWire<T>` 只是把假话挪个地方（形状不对时读到的是 `undefined`）。
//
// 为什么 `value` 不做逐字段校验：`T` 是**调用点声明的类型**（与 `asImpl<T>` 同一条口径），运行期没有值能
// 携带它；这里能判的是「这是不是一个 wire 结果」，业务值本身由端点那份实现负责。
import type { RemoteFailureWire, RemoteResultWire } from "@morlay/zephyr-app/contract";
import { recordView } from "@morlay/session-rdb";

/**
 * 判据：值是一条 wire 结果（`ok` 是布尔，成功的带 `value`、失败的带 `error`）。
 * @param value - 待判的值（`handlers.invoke` 的返回值）。
 * @returns 能不能当 `RemoteResultWire<unknown>` 用。
 */
export function isRemoteResultWire(value: unknown): value is RemoteResultWire<unknown> {
  const record = recordView(value);
  if (record === undefined) return false;
  const ok = record["ok"];
  if (ok === true) return "value" in record;
  if (ok !== false) return false;
  return isRemoteFailureWire(record["error"]);
}

/**
 * 判据：值是一条 wire 失败面（`code` / `message` 都是字符串）。
 * @param value - 待判的值（`error` 那一格）。
 * @returns 能不能当 `RemoteFailureWire` 用。
 */
export function isRemoteFailureWire(value: unknown): value is RemoteFailureWire {
  const record = recordView(value);
  return (
    record !== undefined &&
    typeof record["code"] === "string" &&
    typeof record["message"] === "string"
  );
}

/**
 * 取 wire 结果的业务值；失败就抛（用例要的是「调用成功」这条前提）。
 * @param result - `handlers.invoke(...)` 的返回值。
 * @returns `ok: true` 那一支的 `value`。
 * @throws 结果不是 wire 结果，或那是失败面。
 */
export function valueOfWire<T>(result: unknown): T {
  if (!isWireOf<T>(result)) {
    throw new TypeError(
      "[session-rdb/testing] invoke 的返回值不是 wire 结果（缺 ok / value / error）",
    );
  }
  if (!result.ok) throw new Error(`端点失败：${result.error.code} ${result.error.message}`);
  return result.value;
}

/**
 * 判据：值是一条 wire 结果，并按**调用点声明的** `T` 看它（与 `isRowOf<T>` 同一条口径）。
 *
 * `T` 是调用点说的业务值类型，运行期没有值能携带它——这里能判的只有外层那层结果封装，
 * 判过之后 `value` 就按 `T` 用，调用点不必再断言一次。
 * @param result - `handlers.invoke(...)` 的返回值。
 * @returns 是不是 wire 结果。
 */
function isWireOf<T>(result: unknown): result is RemoteResultWire<T> {
  return isRemoteResultWire(result);
}

/**
 * 取 wire 结果的失败码；成功给 `undefined`。
 * @param result - `handlers.invoke(...)` 的返回值。
 * @returns 失败码，或 `undefined`。
 * @throws 结果不是 wire 结果。
 */
export function errorCodeOfWire(result: unknown): string | undefined {
  const shaped = wireOf(result);
  return shaped.ok ? undefined : shaped.error.code;
}

/**
 * 按 wire 结果看一个值。
 * @param result - `handlers.invoke(...)` 的返回值。
 * @returns 同一个值，按 `RemoteResultWire<unknown>` 看。
 * @throws 它不是 wire 结果（形状不对时早报，别让后面读到 `undefined`）。
 */
function wireOf(result: unknown): RemoteResultWire<unknown> {
  if (!isRemoteResultWire(result)) {
    throw new TypeError(
      "[session-rdb/testing] invoke 的返回值不是 wire 结果（缺 ok / value / error）",
    );
  }
  return result;
}
