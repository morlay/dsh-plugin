import { DeveloperToolsPreference } from "@deepseek-ai/dsh-client-ui-settings/src/client/developer-tools.ts";
// 框架侧复用上游走**源码子路径**（不引公开实现、不引上层包）。
import type {
  ConfigForm,
  ConfigFormSnapshot,
} from "@deepseek-ai/dsh-client-ui-settings/src/client/config-form-types.ts";
import type { SettingsDescribeFace } from "@deepseek-ai/dsh-client-ui-settings/src/client/settings-mirror.ts";
import type { DeveloperToolsSettings } from "@deepseek-ai/dsh-client-ui-settings/src/developer-tools-settings.ts";
import { Injectable } from "@morlay/zephyr";
import { ConfigForms } from "./config-forms.contract.ts";

// **占位实现，且必须失败**：这个空实现只用来满足装配期依赖（`inject(ConfigForms)` 有东西可拿），
// 但真实现由 `SettingsHost`（上游 `ui-settings` 行）提供。
//
// `get()` **抛错而不是返回空 section**：空 section 会让 `ui-theme` / `ui-settings-models` 这类消费方
// 「拿到一个能用的对象、读出来是空」，于是主题静默不生效——这次的主题 bug 就是这条链上一环
// （真实现晚到，消费方订阅了空 section）。**空实现静默返回空值，比抛错糟得多**：报错你会去查，
// 静默你会以为功能本来就这样。
//
// `developerTools` 是唯一的例外：上游把它设成「Host 没给值就当关」（`developer-tools.ts:16` 的
// `?? false`），而 `ui-conversation` 只按 `false` 决定不注册 trajectory —— 那个方向是**安全的**。
// 所以这里按上游形状造一个真实例，scope 用不可写的空表单：读恒为 `false`（与既有行为一致），
// 写按上游语义 reject（「本装配没有开发者工具设置面」）。

/** 占位 scope：不可读、不可写（`developerTools` 的读口因此恒为 `false`）。 */
const PLACEHOLDER_SCOPE: ConfigFormSnapshot<DeveloperToolsSettings> = Object.freeze({
  status: "unavailable",
  value: undefined,
  base: undefined,
  user: undefined,
  revision: undefined,
  writable: false,
});

@Injectable()
export class ConfigFormsDefault extends ConfigForms {
  /**
   * 开发者工具开关：没有宿主设置面时恒关（`ui-conversation` 只读它决定是否注册轨迹视图）。
   *
   * 类型直取上游成员，所以这里必须是上游那个类的实例 —— 造一个真的，scope 给空表单。
   */
  readonly developerTools = new DeveloperToolsPreference({
    getSnapshot: (): ConfigFormSnapshot<DeveloperToolsSettings> => PLACEHOLDER_SCOPE,
    subscribe: (): (() => void) => () => {},
    mutate: async (): Promise<boolean> => false,
    set: async (): Promise<boolean> => false,
    unset: async (): Promise<boolean> => false,
  });

  /**
   * 拿一个命名空间的配置表单。
   * @param _entryId - 命名空间。
   * @throws 永远：真实现由 `SettingsHost` 提供，本占位实现不返回空 section。
   */
  get<T>(_entryId: string): ConfigForm<T> {
    throw new Error(
      `ConfigForms 的真实现未装：需要装 SettingsHost（上游 ui-settings 行）。` +
        `本占位实现不会返回空 section——那会让消费方静默读到空配置（主题/模型页签就是这么失效的）。`,
    );
  }

  /**
   * 共享 describe 镜像的读取面。
   * @throws 永远：本占位实现没有 mirror —— 空 mirror 会让消费方把「不知道」当成「没有」。
   */
  describe(): SettingsDescribeFace {
    throw new Error(
      `ConfigFormsDefault.describe()：装配里装的是占位配置面（没有真 ConfigForms 行）。` +
        `要它请装 fromCordis(ConfigForms, …) 那一行；占位实现给出空 mirror 会让消费方把「不知道」当成「没有」。`,
    );
  }

  /**
   * 跟着命名空间存活的一次注册。
   * @throws 永远：同上，本占位实现没有 mirror 可观察。
   */
  whileServed(
    ..._args: Parameters<ConfigForms["whileServed"]>
  ): ReturnType<ConfigForms["whileServed"]> {
    throw new Error(
      `ConfigFormsDefault.whileServed()：装配里装的是占位配置面（没有真 ConfigForms 行）。` +
        `它靠 describe 镜像判断「Host 在服务哪些命名空间」，而占位实现没有镜像——` +
        `静默返回一个「一次都不跑」的撤销函数，等于让页面永远不出现且没人知道为什么。`,
    );
  }
}
