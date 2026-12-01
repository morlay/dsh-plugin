// 附件存储：上游 `LocalAttachmentStore` 经 `fromCordis` 接管。
//
// **home 由这一行自己给**（`AppEnv.dataDir`），不留在上游的 `$DSH_HOME` / `~/.dsh` 回落上：上游
// `resolveDshHome(config.dshHome)` 读的是进程环境，而部署的数据根只有装配层知道一处（`apps/AGENTS.md`
// 红线③）。留回落 = 同一件事有两个 home：`AppEnv.dataDir` 与 `~/.dsh`。
import { LocalAttachmentStore } from "@deepseek-ai/dsh-attachment-local";
import { Injectable, inject, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { AppEnv } from "@morlay/zephyr-app";
import { AttachmentStore } from "./contract/attachment-store.contract.ts";

/** 行配置的去向：`dshHome` 是本行给的那一位，其余字段原样交给上游 schema。 */
interface AttachmentRowConfig {
  readonly dshHome?: string;
}

@Injectable()
export class AttachmentStoreDefault extends fromCordis(AttachmentStore, LocalAttachmentStore) {
  /** 部署的数据根：附件仓落 `<dataDir>/attachments/v1`（上游在 config 上拼这一段）。 */
  private readonly appEnv = inject.optional(AppEnv);

  override async onInit(ctx: Context): Promise<void> {
    // 行配置给了 `dshHome` 就以它为准（用例要另指一处临时目录）；没给取 `AppEnv.dataDir`。
    // `AppEnv` 缺失只在极简装配里发生，那时保持上游回落。
    const rowConfig = (this.rowConfig ?? {}) as AttachmentRowConfig;
    const dshHome = rowConfig.dshHome ?? this.appEnv?.values.dataDir;
    // 其余行字段要一起交回去：`mount` 的 config 一旦显式给，就不再取 `this.rowConfig`。
    await this.mount(ctx, dshHome === undefined ? undefined : { ...rowConfig, dshHome });
  }
}
