// 两条上游 client 行的**宿主半**：注册它们的 `Config`，并给出装配层默认值（`SettingSchema` 的 base）。
//
// 默认值为什么只能在这里给（外部约束）：上游两行的浏览器半 `apply` 只吃 `ctx`
// （`ui-chat/src/client/apply.ts:90`、`ui-settings-general/src/client/index.ts:85`），
// 外部唯一注入口是它们自己读的 `ctx.configForms.get('<ns>')`，那份值来自宿主 `settings/describe`
// （schema 默认 ⊕ 装配层 base ⊕ 用户层）。所以浏览器侧的包装行给不了这个默认值。
//
// 取值理由、两个 base 的性质差异与上游 bump 版本号时的后果，见
// `packages/agent/.agents/designs/20261127-上游client行的展示默认值.md`。
import * as UiChatPlugin from "@deepseek-ai/dsh-client-ui-chat";
import * as UiSettingsGeneralPlugin from "@deepseek-ai/dsh-client-ui-settings-general";
import {
  WELCOME_NOTICE_SETTINGS_NAMESPACE,
  WELCOME_NOTICE_VERSION,
} from "@deepseek-ai/dsh-client-ui-settings-models/src/onboarding-copy.ts";
import { inject, Injectable, type OnInit } from "@morlay/zephyr";
import { SettingSchema } from "@morlay/zephyr-app";

/** 两条上游 client 行的宿主侧默认值：注册 `Config`，并各给一份装配层 base。 */
@Injectable()
export class ClientRowSettingsDefaults implements OnInit {
  /**
   * 配置 schema 注册表。
   *
   * optional：设置机制（`provideSetting()`）**不属于**本包的宿主面，装配里不装它时这一行没有读者
   * （它注册的就是设置页要读的默认值）。装配器按 inject 声明拓扑排序，装了设置机制的装配必然排在本行之前。
   */
  private readonly schemas = inject.optional(SettingSchema);

  onInit(): void {
    this.schemas?.register(UiChatPlugin.CHAT_SETTINGS_NAMESPACE, UiChatPlugin.Config, {
      transcriptView: "verbose",
    });
    // 命名空间与值都取自上游常量、不手写字面量：上游 bump 版本号时字面量会静默失效（见设计记录第六节）。
    this.schemas?.register(WELCOME_NOTICE_SETTINGS_NAMESPACE, UiSettingsGeneralPlugin.Config, {
      welcomeNoticeVersion: WELCOME_NOTICE_VERSION,
    });
  }
}
