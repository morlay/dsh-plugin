// 上游实验包 sidechat 的浏览器半：composer 的 `/side` 命令 + 右栏「旁支会话」页签。
//
// 它把当前会话在**最近一个完成的 Turn** 处 fork 成子会话（子会话头记 `origin: 'side'`，左侧会话列表不列它），
// 并在右栏为子会话开一个页签。一次 `apply` 注册四件事：`commandUi` 的 `/side`、`resources` 的
// `dsh-resource://sidechat/session/<id>` 资源、`sidebarRightTabs` 的 kind `sidechat`，以及
// `sidebar.right.pane.tab` / `sidebar.right.pane.tab.title` 两个座位 —— 正文里的子会话由
// `sidechat.conversation` 子槽渲染（宿主是上游 `ui-conversation` 的 `conversation.content`）。
//
// 七个上游服务名按名字交进 `mount` 的 deps（与本目录 `shell/sidebar-document-preview-slots.ts` 同一写法）：
// 依赖边由 deps 给，不靠清单位置。但仍有**一条行序约束**，两边都是「注册表由别人建」：
// `sidebarRightTabs` 由 `provideSessionShellSlots()` 的右栏行发布，`commandUi` 由
// `provideSessionInputSlots()` 的 `CommandUiSlot` 发布 —— 所以本行排在两者之后。
import * as SidechatPlugin from "@deepseek-ai/dsh-client-ui-sidechat/client";
import { inject, Injectable, provide, type Context, type ProviderList } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import {
  Locale,
  Resources,
  SidebarRight,
  SidebarRightTabs,
  Slots,
} from "@morlay/zephyr-app/client";
import { CommandUi } from "@morlay/dsh-command/contract";
import { SessionController } from "@morlay/dsh-conversation/contract";

/** sidechat 的浏览器半行。 */
@Injectable()
export class SidechatSlots extends fromCordis(SidechatPlugin) {
  private readonly slots = inject(Slots);

  private readonly locale = inject(Locale);

  private readonly resources = inject(Resources);

  private readonly sidebarRight = inject(SidebarRight);

  private readonly sidebarRightTabs = inject(SidebarRightTabs);

  private readonly sessions = inject(SessionController);

  private readonly commandUi = inject(CommandUi);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, {
      slots: this.slots,
      locale: this.locale,
      resources: this.resources,
      sidebarRight: this.sidebarRight,
      sidebarRightTabs: this.sidebarRightTabs,
      sessions: this.sessions,
      commandUi: this.commandUi,
    });
  }
}

/**
 * 旁支会话（`/side`）的行。
 * @returns provider 清单。
 */
export function provideSidechatUi(): ProviderList {
  return provide([SidechatSlots])();
}
