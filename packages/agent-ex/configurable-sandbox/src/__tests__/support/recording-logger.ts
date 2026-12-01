// 日志替身：记下所有 warn。本包有几条判据落在「退化路径只留一条 warn」上（坏文件 / 默认文件缺条目），
// 没有它就只能靠肉眼看屏幕输出。
import { Injectable, Logger } from "@morlay/zephyr";

@Injectable()
export class RecordingLogger extends Logger {
  /** 记下来的 warn（`format` 与参数拼成一行）。 */
  readonly warns: string[] = [];

  error(): void {}

  warn(...args: unknown[]): void {
    this.warns.push(args.map(String).join(" "));
  }

  info(): void {}

  debug(): void {}
}
