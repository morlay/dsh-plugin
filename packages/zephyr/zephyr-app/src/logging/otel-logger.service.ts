// 宿主进程的 OTel 日志 provider：`@opentelemetry/sdk-logs` 的一层包装。
//
// **不做任何全局声明**（不碰 `globalThis`、不建模块级单例）：provider 是这一行的私有字段，随 fiber 销毁
// （`onDispose` → `shutdown`）。浏览器半有自己的实例，两者不共享状态。
//
// 输出格式由 exporter 决定（`ZEPHYR_LOG_FORMAT`，默认 json）：
//   json —— 一行一条 OTLP Logs 记录（`timeUnixNano` / `severityNumber` / `body` / `attributes` / `resource`），
//           可被 collector 的 filelog receiver 直接吃；
//   text —— 一行人读（`ISO 级别 body k=v …`），本地调试用，字段不丢。
//
// 为什么自己写 exporter 而不是用 `ConsoleLogRecordExporter`：那个是诊断用途的彩色输出，形状不稳定；
// 我们要的是「一行一条、可 `JSON.parse`」这个**协议**。
import { hostname } from "node:os";
import type { HrTime } from "@opentelemetry/api";
import type { LogBody, Logger as OtelLoggerFace } from "@opentelemetry/api-logs";
import { ExportResultCode } from "@opentelemetry/core";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  LoggerProvider,
  SimpleLogRecordProcessor,
  type LogRecordExporter,
  type ReadableLogRecord,
} from "@opentelemetry/sdk-logs";
import { Injectable } from "@morlay/zephyr";

/** 服务名（inject 用它取实例）。 */
export const OTEL_LOGGER_SERVICE = "otelLogger";

/** provider 的配置（装配面可经 `configure(OtelLogger, …)` 覆盖）。 */
export interface OtelLoggerConfig {
  /** `resource['service.name']`：谁在说话（缺省 `zephyr`）。 */
  readonly serviceName?: string;
  /** `resource['service.version']`：给了才写。 */
  readonly serviceVersion?: string;
}

/**
 * `HrTime`（`[秒, 纳秒]`）→ 纳秒字符串（OTLP 的 `timeUnixNano` 是 64 位整数，JSON 里只能是字符串）。
 * @param time - sdk 给的时间。
 * @returns 纳秒字符串。
 */
function nanosOf(time: HrTime): string {
  const [seconds, nanos] = time;
  return (BigInt(seconds) * 1_000_000_000n + BigInt(nanos)).toString();
}

/**
 * 记录正文的文本形（我们的 `Logger` 只写字符串，其余类型按 JSON 折一次）。
 * @param body - OTel 的 `body`。
 * @returns 文本。
 */
function bodyTextOf(body: LogBody | undefined): string {
  if (typeof body === "string") return body;
  if (body === undefined) return "";
  return JSON.stringify(body);
}

/**
 * 一条记录的 resource 表（provider 上那份，含 `service.name` 等）。
 * @param record - sdk 的记录。
 * @returns 扁平表。
 */
function resourceOf(record: ReadableLogRecord): Readonly<Record<string, unknown>> {
  return record.resource.attributes;
}

/**
 * 一条记录 → 一行 JSON（OTLP Logs 的字段名；没有 span 时**不写** `traceId`/`spanId`）。
 * @param record - sdk 的记录。
 * @returns 可 `JSON.stringify` 的对象。
 */
function jsonOf(record: ReadableLogRecord): Record<string, unknown> {
  const severityNumber = record.severityNumber ?? 0;
  return {
    timeUnixNano: nanosOf(record.hrTime),
    observedTimeUnixNano: nanosOf(record.hrTimeObserved),
    severityNumber,
    severityText: record.severityText ?? "",
    body: bodyTextOf(record.body),
    attributes: record.attributes,
    // **没有 span 就不写这两个键**：空串会被收集端当成「有 trace」去 join 一个不存在的 span。
    ...spanOf(record.spanContext),
    resource: resourceOf(record),
  };
}

/**
 * 记录的 span 关联（`spanContext` 是可选字段）。
 * @param spanContext - sdk 记录上的 span 上下文。
 * @returns 可以并进记录的那两格；没有就空对象。
 */
function spanOf(
  spanContext: ReadableLogRecord["spanContext"],
): { readonly traceId?: string; readonly spanId?: string } {
  if (spanContext === undefined) return {};
  return { traceId: spanContext.traceId, spanId: spanContext.spanId };
}

/**
 * 一条记录 → 一行人读文本（同样的字段，`k=v` 平铺）。
 * @param record - sdk 的记录。
 * @returns 一行文本（不含换行）。
 */
function textOf(record: ReadableLogRecord): string {
  const stamp = new Date(Number(BigInt(nanosOf(record.hrTime)) / 1_000_000n)).toISOString();
  const attributes = Object.entries(record.attributes)
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(" ");
  const body = bodyTextOf(record.body);
  return `${stamp} ${record.severityText ?? "INFO"} ${body}${attributes === "" ? "" : ` ${attributes}`}`;
}

/**
 * 写出一行记录的 exporter：`ZEPHYR_LOG_FORMAT=text` 时人读，其余（默认）一行一条 JSON。
 *
 * 每次导出读一次开关（测试因此可以翻），写 stdout（不受 logger 级别过滤）。
 */
class LineLogRecordExporter implements LogRecordExporter {
  /**
   * 导出（`SimpleLogRecordProcessor` 是同步的：emit 之后立刻到这里）。
   * @param logs - 这一批记录。
   * @param resultCallback - 导出结果回执。
   */
  export(logs: ReadableLogRecord[], resultCallback: (result: ExportResult) => void): void {
    const text = process.env.ZEPHYR_LOG_FORMAT === "text";
    for (const record of logs) {
      process.stdout.write(`${text ? textOf(record) : JSON.stringify(jsonOf(record))}\n`);
    }
    resultCallback({ code: ExportResultCode.SUCCESS });
  }

  /** 没有缓冲：无需冲刷。 */
  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  /** 没有资源要放：无需收尾。 */
  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

/** `LogRecordExporter.export` 的回执类型（从接口取，不额外引 core 的类型面）。 */
type ExportResult = Parameters<NonNullable<LogRecordExporter["export"]>>[1] extends (
  result: infer R,
) => void
  ? R
  : never;

/** 一层：sdk-logs 的 `LoggerProvider` 与它的 `Logger`，上游代码直接往 `logger.emit` 写。 */
@Injectable({ name: OTEL_LOGGER_SERVICE })
export class OtelLogger {
  private readonly provider: LoggerProvider;

  /** sdk-logs 的 logger：`emit({ severityNumber, severityText, body, attributes })`。 */
  readonly logger: OtelLoggerFace;

  /**
   * @param config - 装配面的覆盖（`service.name` / `service.version`）。
   */
  constructor(config: OtelLoggerConfig = {}) {
    this.provider = new LoggerProvider({
      resource: resourceFromAttributes({
        "service.name": config.serviceName ?? "zephyr",
        ...(config.serviceVersion === undefined
          ? {}
          : { "service.version": config.serviceVersion }),
        // 环境是**部署形态**：production 之外的构建（含 dev 运行时）都按 dev 记。
        "deployment.environment.name": process.env.NODE_ENV === "production" ? "prod" : "dev",
        "process.pid": process.pid,
        "host.name": hostname(),
      }),
      processors: [new SimpleLogRecordProcessor({ exporter: new LineLogRecordExporter() })],
    });
    this.logger = this.provider.getLogger("zephyr");
  }

  /** 随 fiber 销毁：把 provider 关掉（之后的 `emit` 是空操作）。 */
  protected onDispose(): void {
    void this.provider.shutdown();
  }
}
