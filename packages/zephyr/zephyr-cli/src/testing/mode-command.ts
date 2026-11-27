// 一条只用于验证「启动器折叠了哪些部署值」的假命令：能被配置以绝对路径 import 进清单。
import { inject, Injectable, Logger } from "@morlay/zephyr";
import { Command, type CommandInput } from "../command.ts";
import { CliMode } from "../mode.ts";
import type { ParamSpecs } from "../params.ts";

/** 打印内核折叠出来的监听端口 / 地址（`CliMode.port` / `CliMode.host`）。 */
@Injectable({ multi: true })
export class ModeCommand extends Command {
  readonly path = ["mode"];

  readonly description = "打印折叠后的监听端口与地址（仅测试用）";

  readonly params: ParamSpecs = {};

  private readonly mode = inject(CliMode);

  private readonly logger = inject(Logger);

  /**
   * @returns 固定退出码 0。
   */
  async run(_input: CommandInput): Promise<number> {
    this.logger.info("mode %s %s", String(this.mode.port), String(this.mode.host));
    return 0;
  }
}
