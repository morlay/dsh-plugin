import * as SessionTitleLlmPlugin from "@deepseek-ai/dsh-session-title-first-prompt-llm";
import {
  Config as SessionTitleLlmConfigSchema,
  type Config as SessionTitleLlmConfig,
} from "@deepseek-ai/dsh-session-title-first-prompt-llm";
import { Injectable, inject, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { Llm } from "@morlay/dsh-agent";
import { SessionStore } from "@morlay/dsh-session";
import { SessionTitle } from "@morlay/dsh-conversation/contract";
import { plainRecordOf } from "./row-config.ts";

/** 默认配置：上游 Config 的几个执行控制都是必填（装配面用 `configure` 覆盖）。 */
const DEFAULT_CONFIG: SessionTitleLlmConfig = {
  targetWords: 5,
  targetCjkCharacters: 10,
  maxInputBytes: 4096,
  maxOutputTokens: 4096,
  timeoutMs: 60000,
};

@Injectable()
export class SessionTitleLlm extends fromCordis(SessionTitleLlmPlugin) {
  sessionTitle = inject(SessionTitle);

  llm = inject(Llm);

  sessions = inject(SessionStore);

  /**
   * 行配置（清单条目的 `config`，`configure` 可覆盖）：基类已接住，缺省用本文件的 `DEFAULT_CONFIG`。
   *
   * 先与本文件的默认值并起来再走**上游那份 schema**：清单里只写差异项是常态，而「缺的字段」
   * 不能靠断言补——校验不过就是配置错，抛在装配期，别让上游构造读到 `undefined`。
   */
  private get rowOptions(): SessionTitleLlmConfig {
    return SessionTitleLlmConfigSchema(Object.assign({}, DEFAULT_CONFIG, plainRecordOf(this.rowConfig)));
  }

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, this.rowOptions, {
      sessionTitle: this.sessionTitle,
      llm: this.llm,
      sessions: this.sessions,
    });
  }
}