// 响应式契约（上游 `dsh-client-ui-responsive` 的 `uiResponsive` 服务）。
//
// 上游这个服务**没有任何公开成员**：它只是 `useMediaQuery` / `useMobile` 两个 GlobalStandardProps 的 owner
// （构造里 `ctx.slots.provideRoot({ keyedHooks: { mediaQuery }, props: { useMobile } })`）。
// 上游 six 个 client 行的 `inject` 带它，作用是**排序**：组件读那两个 props 的行必须等它发布完。
// 所以契约是空抽象类——它存在的意义是令牌身份（装配顺序与 `without()` 的定位点），不是成员面。
import { Injectable } from "@morlay/zephyr";

@Injectable({ name: "uiResponsive" })
export abstract class UiResponsive {}
