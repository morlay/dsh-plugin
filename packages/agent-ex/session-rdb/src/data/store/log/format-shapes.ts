// 导出 / 迁移面上的**两套同形不同名**的类型之间的显式转换点：
//
//   一等形状（本包的读面）  `SessionHeader` / `SessionEvent`
//   格式目录的 JSON 面      `SessionFormatHeader` / `SessionFormatEvent`
//
// 两者字段同名同值，但**不能逐字段重写**：`isSeeded` / `delegationDepth` 这类可选位一旦重写就会变样，
// 导出与迁移都要求一字不差。所以两个方向各给一个守卫：核「版本、坐标、data 都在」，核过就把同一个对象
// 认成对面那一份（这里只转换类型，不动值）。
import type { SessionEvent, SessionHeader } from "@morlay/dsh-session/contract";
import type { SessionFormatEvent, SessionFormatHeader } from "@morlay/dsh-session/contract";
import { recordView } from "../../record.ts";

export function isFormatHeader(value: unknown): value is SessionFormatHeader {
  const header = recordView(value);
  if (header === undefined) return false;
  if (typeof header["version"] !== "number") return false;
  if (typeof header["id"] !== "string") return false;
  if (typeof header["createdAt"] !== "number") return false;
  if (typeof header["isSeeded"] !== "boolean") return false;
  return typeof header["delegationDepth"] === "number";
}

export function isFormatEvent(value: unknown): value is SessionFormatEvent {
  const event = recordView(value);
  if (event === undefined) return false;
  if (typeof event["type"] !== "string" || event["type"] === "") return false;
  if (typeof event["seq"] !== "number" || !Number.isSafeInteger(event["seq"])) return false;
  if (typeof event["time"] !== "number") return false;
  return "data" in event;
}

/** 格式面的 header 认成一等形状（字段相同，不做任何改写）。 */
export function isSessionHeader(value: unknown): value is SessionHeader {
  const header = recordView(value);
  if (header === undefined) return false;
  if (typeof header["version"] !== "number") return false;
  if (typeof header["id"] !== "string") return false;
  return typeof header["createdAt"] === "number";
}

/** 格式面的事件认成一等形状（字段相同，不做任何改写）。 */
export function isSessionEvent(value: unknown): value is SessionEvent {
  return isFormatEvent(value);
}
