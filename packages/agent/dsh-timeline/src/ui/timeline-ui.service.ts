// 上游 timeline 的浏览器半：右栏页签（任务树）+ 输入区进度 dock + 工具卡。
//
// 上游 `inject` 的七个名字按名字交进 `mount` 的 deps，理由同宿主半：给依赖边，不靠清单位置。
// **不装 `@deepseek-ai/dsh-client-ui-plugin-manager`**：那是插件市场页，本部署故意没有；
// 它在 timeline 里只是 `import type {}`（类型合并），运行期零边。缺它的唯一后果是本行的设置表单
// 无处可去（slot `plugins.bundle.config` 由那个页面声明），其余全在。
import * as TimelineClientPlugin from "@deepseek-ai/dsh-timeline/client";
import { inject, Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import {
  ClientConnection,
  ConfigForms,
  Locale,
  SidebarRight,
  SidebarRightTabs,
  Slots,
} from "@morlay/zephyr-app/client";
import { SessionController } from "@morlay/dsh-session/endpoint";

/** timeline 的浏览器半行。 */
@Injectable()
export class TimelineUi extends fromCordis(TimelineClientPlugin) {
  private readonly slots = inject(Slots);

  private readonly locale = inject(Locale);

  private readonly sidebarRightTabs = inject(SidebarRightTabs);

  private readonly sidebarRight = inject(SidebarRight);

  private readonly configForms = inject(ConfigForms);

  private readonly connection = inject(ClientConnection);

  private readonly sessions = inject(SessionController);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, {
      slots: this.slots,
      locale: this.locale,
      sidebarRightTabs: this.sidebarRightTabs,
      sidebarRight: this.sidebarRight,
      configForms: this.configForms,
      connection: this.connection,
      sessions: this.sessions,
    });
  }
}
