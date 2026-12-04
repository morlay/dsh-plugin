// 装配收尾的日志出口：把行作用域里的 `ctx.logger` 接到 stdout。
//
// 为什么需要它：cordis 的 `ctx.logger` 默认没有 exporter（消息只进内存），所以 `[routes]` / `[rpc]`
// 这类装配观测点在真实启动时看不见——只有单测里通过 `ctx.logger.exporter()` 捕获得到。
import { format } from "node:util";
// cordis 的 `ctx.logger` 与本包的结构化出口同名不同物：前者是行作用域的日志面（`LoggerService`），
// 后者是 OTel 记录面（`Logger`）——两个都要，所以显式改名。
import { inject, Injectable, Logger as CordisLogger } from "@morlay/zephyr";
import { isLogging, Logger, type LogAttributes } from "../logging/logger.service.ts";

/** 需要透出的最小 exporter 面（cordis 的 `Exporter`；这里只用到 `export`）。 */
interface ExporterFace {
  export(message: { name?: string; level?: number; args: readonly unknown[] }): void;
}

/**
 * 取 logger 上的 `exporter`（cordis `LoggerService` 的成员，契约 `Logger` 只声明 severity 方法）。
 *
 * 按成员在不在判：没有 exporter 的 logger（替身、精简装配）直接给 `undefined`，调用方跳过即可。
 * @param logger - `inject(Logger)` 拿到的实例。
 * @returns 已绑定 `this` 的 `exporter`，或 `undefined`。
 */
function exporterOf(logger: object): ((exporter: ExporterFace) => void) | undefined {
  // `Reflect.apply` 把「调用」做成真类型：`this` 仍是那个 logger（上游按 `this` 读内部状态）。
  const value: unknown = Reflect.get(logger, "exporter");
  if (typeof value !== "function") return undefined;
  return (exporter: ExporterFace): void => {
    Reflect.apply(value, logger, [exporter]);
  };
}

/**
 * 这一级要不要附调用栈：警告（1）与错误（0）默认附；`ZEPHYR_LOG_STACKS=0` 关掉。
 *
 * 附栈的理由：被吞掉的失败（监听器抛错、被 catch 成一行文案的异常）只剩一句 message，
 * 没有栈就看不出「谁在什么路径上触发的」——补在这里是唯一不用改上游代码的地方。
 */
const STACKS_BY_DEFAULT = process.env.ZEPHYR_LOG_STACKS !== "0";

/**
 * 调用方栈（跳过本文件里固定的几帧）。
 * @param skip - 从 `new Error()` 的栈里跳过的帧数（含第一行 `Error`）。
 * @returns 每帧一行的缩进文本；拿不到栈时为空串。
 */
export function callerStackOf(skip: number): string {
  const stack = new Error().stack;
  if (stack === undefined) return "";
  return stack
    .split("\n")
    .slice(skip)
    .filter((line) => line.trim() !== "")
    .map((line) => `  ${line.trim()}`)
    .join("\n");
}

/**
 * cordis 的级别 → OTel 严重级别（0 最严重）：ERROR 17 / WARN 13 / INFO 9 / DEBUG 5。
 * @param level - cordis 的 level。
 * @returns OTel 的 severityNumber。
 */
function severityOf(level: number): number {
  if (level <= 0) return 17;
  if (level === 1) return 13;
  if (level === 2) return 9;
  return 5;
}

/**
 * 一条日志的最终文本：格式化 +（警告/错误时）调用栈。
 * @param args - cordis 的 printf 参数。
 * @param level - cordis 的级别（0 最严重）。
 * @param stacks - 是否允许附栈（默认取环境开关）。
 * @returns 要写出的一行或多行文本（不含结尾换行）。
 */
export function logLineOf(
  args: readonly unknown[],
  level: number,
  stacks: boolean = STACKS_BY_DEFAULT,
): string {
  // 用 node 的 `format` 展开 `%s`/`%o` 这类占位符（cordis 的 message.args 就是 printf 参数）。
  // `format(fmt?, ...args)` 的第一个参数可选：空数组直接给空串（`format()` 本来也返回空串）。
  const [first, ...rest] = args;
  const text = first === undefined ? "" : format(first, ...rest);
  return level <= 1 && stacks ? `${text}\n${callerStackOf(3)}` : text;
}

/** 一条 cordis 日志消息（`LoggerService.exporter` 收到的那个形状）。 */
export interface CordisLogMessage {
  /** 发消息的 logger 作用域（`log.logger`）。 */
  readonly name?: string | undefined;
  /** cordis 的级别（0 最严重）。 */
  readonly level?: number | undefined;
  /** printf 参数。 */
  readonly args: readonly unknown[];
}

/** 一条 cordis 消息该按哪一级写出去（`severityOf` 的同一套映射，只是落成方法名）。 */
type LogCall = "error" | "warn" | "info" | "debug";

/**
 * cordis 的级别 → 我们的记录方法（0 最严重：ERROR / WARN / INFO / DEBUG）。
 * @param level - cordis 的 level。
 * @returns 方法名。
 */
function callOf(level: number): LogCall {
  const severityNumber = severityOf(level);
  if (severityNumber >= 17) return "error";
  if (severityNumber >= 13) return "warn";
  if (severityNumber >= 9) return "info";
  return "debug";
}

/** 一条 cordis 消息的映射结果（正文 + 结构化字段 + 该走哪一级）。 */
export interface CordisLogEntry {
  /** 该调哪个方法（`error` / `warn` / `info` / `debug`）。 */
  readonly call: LogCall;
  /** 一句人读的正文。 */
  readonly body: string;
  /** 结构化字段（`log.logger` 等；没有就不给）。 */
  readonly attributes?: LogAttributes;
}

/**
 * cordis 的一条 message → 一条记录（级别、正文、logger 作用域）。
 *
 * 抽成纯函数是为了让判据只咬「映射对不对」（不必起一个带 exporter 的 cordis logger）：
 * 调用点（`this.logger.error("…", …)` 那几十处）因此一行都不用改，产出就是同一套模型。
 * @param message - cordis 的 message。
 * @returns 记录（时间与 resource 由 OTel provider 补）。
 */
export function logEntryOf(message: CordisLogMessage): CordisLogEntry {
  const level = message.level ?? 1;
  const name = message.name;
  return {
    call: callOf(level),
    body: logLineOf(message.args, level),
    // `log.logger` 是 OTel 的 semconv 名（记录这条消息是哪个 logger 作用域发的）。
    ...(name === undefined || name === "" ? {} : { attributes: { "log.logger": name } }),
  };
}

@Injectable()
export class LoggerExporterDefault {
  /** cordis 的行作用域日志（被接管的那一面）。 */
  private readonly cordis = inject(CordisLogger);

  /** 结构化记录出口（装配给了就用装配那份；构造期拿到的是占位符，见 `isLogging`）。 */
  private readonly provided = inject.optional(Logger);

  protected onInit(): void {
    const exportWith = exporterOf(this.cordis);
    if (exportWith === undefined) return;
    // 装配观测点（路由表、RPC 拦截）属于运行期契约，不是调试探针：所有级别都进同一条出口
    // （exporter 决定 json / text），不再「ERROR 走 stderr、其余走 stdout」——那份分流只对终端人读有意义，
    // 而结构化日志要的是**一条流**（收集端按 severity 分档，不按 fd）。
    const logger = isLogging(this.provided) ? this.provided : undefined;
    if (logger === undefined) return;
    exportWith({
      export: (message) => {
        const entry = logEntryOf(message);
        if (entry.attributes === undefined) logger[entry.call](entry.body);
        else logger[entry.call](entry.body, entry.attributes);
      },
    });
  }
}
