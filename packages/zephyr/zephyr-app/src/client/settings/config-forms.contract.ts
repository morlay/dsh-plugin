// 配置表单契约（上游 `dsh-client-ui-settings` 的 `configForms` 服务）：locale/theme 读各自命名空间的表单。
// 契约名与上游服务名一致（`configForms`），上游按名字读它。
// 框架侧复用上游走**源码子路径**（不引公开实现、不引上层包）。
import type { ConfigForm } from "@deepseek-ai/dsh-client-ui-settings/src/client/config-form-types.ts";
import type { ConfigForms as ConfigFormsFace } from "@deepseek-ai/dsh-client-ui-settings/src/client/config-form.ts";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/contract";

@Injectable({ name: "configForms" })
export abstract class ConfigForms {
  abstract get<T>(entryId: string): ConfigForm<T>;

  /**
   * 共享 describe 镜像的读取面（跨命名空间的 schema 内省、已服务命名空间目录）。
   *
   * 与 {@link get} 同源：两者都从同一个快照派生，所以对「文档里有什么」不会给出矛盾答案。
   */
  abstract describe(): ReturnType<ConfigFormsFace["describe"]>;

  /**
   * 只要 Host 还在服务某些命名空间之一，就保持一次注册活着。
   *
   * 页面编辑别人拥有的命名空间时走它：从没装配过那个拥有者的部署，不会留下这个页面的痕迹。
   * @param namespaces - 这次注册跟随的设置命名空间。
   * @param register - 注册贡献（拿到 Host 当前服务的全部命名空间），返回它的撤销函数。
   * @returns 结束观察、并撤销存活注册的函数。
   */
  abstract whileServed(
    ...args: Parameters<ConfigFormsFace["whileServed"]>
  ): ReturnType<ConfigFormsFace["whileServed"]>;

  /**
   * 开发者工具开关（上游 `configForms.developerTools`）。
   *
   * `ui-conversation` 在读：关闭时它不注册 trajectory（轨迹）视图。
   *
   * **类型直取上游成员**（与 `settings-schema.contract.ts` 同一做法）：上游声明成
   * `class DeveloperToolsPreference`（带 `private scope`），手写结构化接口在结构类型上必然不可赋值，
   * 那会让守卫永远红着——而红着的原因不是我们少写了什么，是「我们抄了一遍」。
   */
  abstract readonly developerTools: ConfigFormsFace["developerTools"];
}

/**
 * 方向①（上游有、我们缺）：上游 `ConfigForms` 有而契约没列的成员，在这里报出来。
 *
 * 面取上游**接口**（上游 `class ConfigForms extends Service` 就 implements 它）。
 */
export type ConfigFormsCovered = AssertTrue<AssertCoveredStrict<ConfigFormsFace, ConfigForms>>;

/** 方向②（我们多、上游没有）：契约多出来的成员，在这里报出来。 */
export type ConfigFormsNoExtra = AssertTrue<AssertCoveredStrict<ConfigForms, ConfigFormsFace>>;
