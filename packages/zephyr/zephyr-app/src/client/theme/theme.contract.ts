// 主题契约（上游 `dsh-client-ui-theme` 的 `theme` 服务）：layout 按名字读它。
//
// 面取上游**服务类** `ThemeRuntime`：`ctx.provide('theme', theme)` 发布的就是它的实例，
// 上游行按类面用（设置行经注入面调 `setFontSize` / `setFontFamily`）。
import type { ThemeRuntime } from "@deepseek-ai/dsh-client-ui-theme/client";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/contract";

@Injectable({ name: "theme" })
export abstract class Theme {
  abstract readonly getTheme: ThemeRuntime["getTheme"];

  abstract readonly setTheme: ThemeRuntime["setTheme"];

  abstract readonly register: ThemeRuntime["register"];

  /** 改一个角色的字号（上游字号设置行的注入面走它，`ui-theme/src/client/index.ts:650`）。 */
  abstract readonly setFontSize: ThemeRuntime["setFontSize"];

  /** 改一个角色的字体列表（同上，`:649`）。 */
  abstract readonly setFontFamily: ThemeRuntime["setFontFamily"];

  /** 叠一层 token 覆盖（按 source 一层，后叠的按 token 胜出）。 */
  abstract readonly overrideTokens: ThemeRuntime["overrideTokens"];

  /** 导出当前 token 目录（不读 DOM / 计算样式）。 */
  abstract readonly exportInspectTokens: ThemeRuntime["exportInspectTokens"];
}

/** 方向①（上游有、我们缺）：上游 `ThemeRuntime` 有而契约没列的成员，在这里报出来。 */
export type ThemeCovered = AssertTrue<AssertCoveredStrict<ThemeRuntime, Theme>>;

/** 方向②（我们多、上游没有）：契约多出来的成员，在这里报出来。 */
export type ThemeNoExtra = AssertTrue<AssertCoveredStrict<Theme, ThemeRuntime>>;
