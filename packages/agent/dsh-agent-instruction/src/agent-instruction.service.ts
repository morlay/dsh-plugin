// agent 指令（纯实现行，不声明契约）。
//
// 上游那一行读**两个** home（`resolveDiscoveryConfig` → `resolveDshHome` / `resolveAgentsHome`），
// 缺省都回落到进程环境。逐位判过，两者不是一回事：
//
// - `dshHome`（`$DSH_HOME`，再 `~/.dsh`）：**本部署的数据根**下的用户级指令根。装配给了 `AppEnv.dataDir`
//   却让这里读 `~/.dsh` 就是两个 home（`apps/AGENTS.md` 红线③），所以从 `AppEnv` 钉。
// - `agentsHome`（`$DSH_AGENTS_HOME`，再 `~/.agents`）：**跨 agent 共享的用户配置根**。它回答「这台机器上
//   所有 agent 共享什么」，不是「这个部署的数据放哪」——由 `DSH_AGENTS_HOME` 决定（bundle 层那一处授权
//   读点），本行**不接管**。把它钉到 `dataDir`，同一台机器上的两个部署就互相看不见对方写的 `AGENTS.md`。
import * as AgentInstructionsPlugin from "@deepseek-ai/dsh-agent-instructions";
import { Injectable, inject, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { AppEnv } from "@morlay/zephyr-app";
import { WorkingDirectory, AgentDirectory } from "@morlay/dsh-agent";

/** 指令链每段的 UTF-8 字节上限（上游 `maxBytes` 必填，schema 没有默认值）。 */
const MAX_BYTES = 64 * 1024;

/** 交给上游的 config：`dshHome` 按部署数据根钉，其余取上游默认。 */
interface AgentInstructionConfig {
  readonly maxBytes: number;
  readonly dshHome?: string;
}

@Injectable()
export class AgentInstruction extends fromCordis(AgentInstructionsPlugin) {
  agents = inject(AgentDirectory);

  workingDirectory = inject(WorkingDirectory);

  /** 部署的数据根：用户级指令从 `<dataDir>` 下的候选文件读。 */
  private readonly appEnv = inject.optional(AppEnv);

  override async onInit(ctx: Context): Promise<void> {
    const rowConfig = (this.rowConfig ?? {}) as Partial<AgentInstructionConfig>;
    const dshHome = rowConfig.dshHome ?? this.appEnv?.values.dataDir;
    const config: AgentInstructionConfig = {
      maxBytes: rowConfig.maxBytes ?? MAX_BYTES,
      ...(dshHome === undefined ? {} : { dshHome }),
    };
    await this.mount(ctx, config, {
      agents: this.agents,
      workingDirectory: this.workingDirectory,
    });
  }
}
