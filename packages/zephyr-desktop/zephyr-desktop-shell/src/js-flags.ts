// 主进程 V8 的启动参数：**一处给值**，`app.ts` 在 ready 之前挂到命令行上。
//
// Electron 缺省 `--max-old-space-size=4096`：读会话历史（每页 500 条）时 V8 敢把堆推到 1 GiB 以上才
// full GC，活动监视器按 footprint 记账，于是常驻数字长期停在 1.3–1.6 G（其中大半是已释放页被 macOS
// 压缩的记账）。压到 2048 让 full GC 更早介入，堆高水位与 footprint 一起下移；代价是 GC 频率略升。
//
// 这条 flag 经 Electron 的 `js-flags` 下发，**渲染进程与 worker 一起生效**：页面侧的 JS 堆在几百 MiB，
// 2 GiB 有余量。要两端不同值就得各自起进程，这里不做。

/**
 * 主进程 V8 堆上限（MiB）。
 */
export const MAIN_PROCESS_MAX_OLD_SPACE_MB = 2048;

/**
 * `js-flags` 的值。
 * @returns 命令行实参。
 */
export function jsFlagsOf(): string {
  return `--max-old-space-size=${String(MAIN_PROCESS_MAX_OLD_SPACE_MB)}`;
}

/**
 * 命令行的最小面（用例给假适配器，不必真拉起 Electron）。
 */
export interface CommandLineLike {
  /**
   * 追加一个开关。
   * @param name - 开关名。
   * @param value - 开关值。
   */
  appendSwitch(name: string, value?: string): void;
}

/**
 * 把 V8 上限挂到命令行上。
 * @param commandLine - `app.commandLine`；必须在 `ready` 之前调用。
 */
export function applyJsFlags(commandLine: CommandLineLike): void {
  commandLine.appendSwitch("js-flags", jsFlagsOf());
}