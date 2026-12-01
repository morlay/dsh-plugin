// 响应式行（上游 `ui-responsive` 的 client 半）：发布 `useMediaQuery` / `useMobile` 两个 GlobalStandardProps。
//
// 上游是 `Service` 子类（`super(ctx, 'uiResponsive')`），`static inject = ['slots']`——两个 props 经
// `ctx.slots.provideRoot({ keyedHooks, props })` 发出去，所以只要 `slots`。
//
// 为什么这一行必须在链里：上游 six 个 client 行（`ui-agent-preset` / `ui-conversation` /
// `ui-model-selection` / `ui-session-panel` / `ui-settings-account` / `ui-sidebar-right`）的 `inject` 带
// `uiResponsive`——缺它装配期直接报「既没交 deps、也不在 store 里」，装了但排在后面则它们的 `onInit`
// 读不到那两个 props（`useMobile` 恒 `undefined`，界面上是「手机上不收敛的布局」，不报错）。
// 上游这个 client 半是**默认导出的 `Service` 子类**（不是 `name/inject/apply` 的函数插件）：按类交给 `fromCordis`
// 才会走 `new upstream(ctx, config)` 那条路（`apply` 形态找不到 `apply`）。
import UiResponsiveService from "@deepseek-ai/dsh-client-ui-responsive/client";
import { inject, Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { Slots } from "../renderer/slots.contract.ts";
import { UiResponsive } from "./ui-responsive.contract.ts";

@Injectable()
export class UiResponsiveDefault extends fromCordis(UiResponsive, UiResponsiveService) {
  private readonly slots = inject(Slots);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, { slots: this.slots });
  }
}
