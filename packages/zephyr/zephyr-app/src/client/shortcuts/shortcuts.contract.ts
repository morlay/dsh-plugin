// 快捷键命令契约（上游 `dsh-client-shortcuts` 的 `shortcuts` 服务）：layout 按名字读它。
//
// 面取上游**接口** `Shortcuts`（`src/client/types.ts:83`）而不是实现类：实现类 `ShortcutsService`
// 是 `Service` 子类，`implements` 它，上游所有消费方也都按这个接口写类型。
import type { Shortcuts as ShortcutsFace } from "@deepseek-ai/dsh-client-shortcuts/client";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/contract";

@Injectable({ name: "shortcuts" })
export abstract class Shortcuts {
  abstract readonly register: ShortcutsFace["register"];

  abstract readonly registerFixed: ShortcutsFace["registerFixed"];

  abstract readonly describeBinding: ShortcutsFace["describeBinding"];

  /** 生效的键位目录（`ui-settings-general` 的设置页要读它渲染快捷键表）。 */
  abstract readonly catalog: ShortcutsFace["catalog"];

  /** 运行环境（`web` / `desktop`）——上游多行按它分支（桌面专属的固定键、原生桥）。 */
  abstract readonly runtime: ShortcutsFace["runtime"];

  /** 键位平台（`web:macos` / `desktop:windows` …），默认键位按它取。 */
  abstract readonly platform: ShortcutsFace["platform"];

  /** 已接受的键位配置快照（设置页读它渲染草稿基线）。 */
  abstract readonly config: ShortcutsFace["config"];

  /** 固定动作（不可编辑）的目录：与 {@link catalog} 分开，它们不占用可编辑绑定。 */
  abstract readonly fixedCatalog: ShortcutsFace["fixedCatalog"];

  /**
   * Host 同步下来的「连按两次 Escape 停止」最大间隔（毫秒）。
   *
   * 每次读都读最新的同步值（上游运行期是 getter，`index.ts:84`）。
   */
  abstract readonly stopSequenceMs: ShortcutsFace["stopSequenceMs"];

  /**
   * 观察本地已仲裁的输入（固定动作与序列）。
   *
   * **上游 `ui-theme` 靠它装字号快捷键**（`ui-theme/src/client/index.ts:577`）：我们不调，不等于上游不调。
   */
  abstract readonly observeFixedInput: ShortcutsFace["observeFixedInput"];

  /** 保存一次审阅过的键位编辑（失败时保留已接受的值与调用方的草稿）。 */
  abstract readonly edit: ShortcutsFace["edit"];

  /** 录制层挂载时压住原生菜单加速键（桌面专属）。 */
  abstract readonly recording: ShortcutsFace["recording"];

  /** 用当前已接受的键位版本请求关闭桌面窗口（桌面专属）。 */
  abstract readonly closeWindow: ShortcutsFace["closeWindow"];
}

/** 方向①（上游有、我们缺）：上游 `Shortcuts` 接口有而契约没列的成员，在这里报出来。 */
export type ShortcutsCovered = AssertTrue<AssertCoveredStrict<ShortcutsFace, Shortcuts>>;

/** 方向②（我们多、上游没有）：契约多出来的成员，在这里报出来。 */
export type ShortcutsNoExtra = AssertTrue<AssertCoveredStrict<Shortcuts, ShortcutsFace>>;
