// 技能的用户级来源：上游 `skill-filesystem` 经 `fromCordis` 接管。
//
// 上游那一行读**两个** home，缺省都回落到进程环境：
//
// - `resolveDshHome(config.dshHome)`（`$DSH_HOME`，再 `~/.dsh`）→ 用户级技能根 `<home>/skills`。
//   这是**本部署的数据根**，必须跟着 `AppEnv.dataDir`（`apps/AGENTS.md` 红线③：部署值只有一处）。
// - `resolveAgentsHome(config.agentsHome)`（`$DSH_AGENTS_HOME`，再 `~/.agents`）→ **跨 agent 共享的
//   用户配置根**。它是「这台机器上所有 agent 共享什么」的事实，不是某个部署的数据根：由 `DSH_AGENTS_HOME`
//   决定（bundle 层那一处授权读点），本行**不接管**它。把它钉到 `dataDir` 反而会让同一台机器上的两个
//   部署互相看不见对方装的技能。
import { Skill } from "./contract/skill.contract.ts";
import * as SkillFilesystemPlugin from "@deepseek-ai/dsh-skill-filesystem";
import { Injectable, inject, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { AppEnv } from "@morlay/zephyr-app";

/** 行配置的去向：`dshHome` 是本行给的那一位，其余字段原样交给上游 schema。 */
interface SkillFilesystemRowConfig {
  readonly dshHome?: string;
}

@Injectable()
export class SkillFilesystem extends fromCordis(SkillFilesystemPlugin) {
  skills = inject(Skill);

  /** 部署的数据根：用户级技能落 `<dataDir>/skills`。 */
  private readonly appEnv = inject.optional(AppEnv);

  override async onInit(ctx: Context): Promise<void> {
    const rowConfig = (this.rowConfig ?? {}) as SkillFilesystemRowConfig;
    const dshHome = rowConfig.dshHome ?? this.appEnv?.values.dataDir;
    await this.mount(ctx, dshHome === undefined ? undefined : { ...rowConfig, dshHome }, {
      skills: this.skills,
    });
  }
}
