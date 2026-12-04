import { provide } from "@morlay/zephyr";
import { Logger } from "../logging/logger.service.ts";
import { OtelLogger } from "../logging/otel-logger.service.ts";
import { LoggerExporterDefault } from "./logger-exporter.service.ts";

/**
 * 日志出口行：装配收尾把 `ctx.logger` 接到**结构化出口**（`[routes]` / `[rpc]` 这类观测点因此可见）。
 *
 * 两层日志跟着这份清单走：只装「日志」不装 web 面的装配也能有出口（`provideWeb()` 里也列了同一对，
 * 两个清单同时用时由装配的令牌表去重）。
 */
export const provideLoggerExporter = provide([LoggerExporterDefault, OtelLogger, Logger]);
