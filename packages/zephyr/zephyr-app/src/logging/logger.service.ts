// 二层：把调用方的 `info/warn/error/debug` 转成 OTel 记录，**只做转发**——
// 上游（cordis `ctx.logger` 的 exporter、web 请求日志、RPC 首字节计时）都对接这一层，不直接碰 sdk-logs。
import type { AnyValueMap, SeverityNumber as LogSeverityNumber } from "@opentelemetry/api-logs";
import { SeverityNumber } from "@opentelemetry/api";
import { inject, Injectable } from "@morlay/zephyr";
import { isObjectLike } from "@morlay/zephyr-app/contract";
import { OtelLogger } from "./otel-logger.service.ts";

/**
 * 判据：值能当 **sdk-logs 的** `SeverityNumber` 用（枚举是数字常量：`1..24`）。
 *
 * 为什么要这一跳：`@opentelemetry/api` 与 `@opentelemetry/api-logs` 各声明了一份同值的枚举，
 * 类型上是两个身份（不能直接互赋）。这里按**运行期的数字域**判一次，比在调用点写断言更能说明「它们同值」。
 * @param value - `@opentelemetry/api` 的那个值。
 * @returns 能不能当 sdk-logs 的 severity number 用。
 */
function isLogSeverityNumber(value: unknown): value is LogSeverityNumber {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 24;
}

/**
 * 取 `SeverityNumber`（判过再交给 emit：上游 `emit` 的声明面比运行期窄，这里不靠断言过桥）。
 * @param value - 契约面给的值。
 * @returns 同一个值。
 * @throws 它不是合法的 severity number。
 */
function severityNumberOf(value: SeverityNumber): LogSeverityNumber {
  // 先落到 `unknown` 再判：两个枚举的身份不同，直接对 `SeverityNumber` 收窄会留下「交叉类型」。
  const candidate: unknown = value;
  if (!isLogSeverityNumber(candidate)) {
    throw new TypeError(`[zephyr-app] severityNumber 越界：${String(value)}`);
  }
  return candidate;
}

/** 服务名（inject 用它取实例）。 */
export const LOGGER_SERVICE = "logger";

/** 结构化字段：只放标量（OTel 的 `AttributeValue` 不含嵌套对象，嵌套请展开成扁平键）。 */
export type LogAttributes = AnyValueMap;

/**
 * 值的形状判据：一个真的记录出口。
 *
 * 为什么要判：`inject.optional(X)` 在**构造期**给的是占位符（有对象、没有成员），真实例（或没有提供者的
 * `undefined`）要等装配阶段才换上。所以「有没有装这一行」只能在使用时按形状看，不能在字段初值里 `??`。
 * @param value - `inject.optional(Logger)` 拿到的值。
 * @returns 是不是可用的出口。
 */
export function isLogging(value: unknown): value is Logger {
  return isObjectLike(value) && typeof Reflect.get(value, "info") === "function";
}

/** 两条消息面的转发层：`body` 是给人读的一句话，结构化字段一律走 `attributes`。 */
@Injectable({ name: LOGGER_SERVICE })
export class Logger {
  private readonly otel = inject(OtelLogger);

  /** 常规信息。 */
  info(body: string, attributes?: LogAttributes): void {
    this.emit(SeverityNumber.INFO, "INFO", body, attributes);
  }

  /** 可恢复的异常情况。 */
  warn(body: string, attributes?: LogAttributes): void {
    this.emit(SeverityNumber.WARN, "WARN", body, attributes);
  }

  /** 失败。 */
  error(body: string, attributes?: LogAttributes): void {
    this.emit(SeverityNumber.ERROR, "ERROR", body, attributes);
  }

  /** 调试细节。 */
  debug(body: string, attributes?: LogAttributes): void {
    this.emit(SeverityNumber.DEBUG, "DEBUG", body, attributes);
  }

  private emit(
    severityNumber: SeverityNumber,
    severityText: string,
    body: string,
    attributes?: LogAttributes,
  ): void {
    this.otel.logger.emit({
      severityNumber: severityNumberOf(severityNumber),
      severityText,
      body,
      ...(attributes === undefined ? {} : { attributes }),
    });
  }
}