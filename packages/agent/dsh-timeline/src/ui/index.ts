// 浏览器半的装配出口：一行。
import { provide } from "@morlay/zephyr";
import { TimelineUi } from "./timeline-ui.service.ts";

/**
 * 装 timeline 的浏览器半（右栏页签 / 输入区 dock / 工具卡）。
 *
 * 装配面要 `without(TimelineUi)` 时按实现类定位，所以实现类也从这里出。
 * @returns provider 清单。
 */
export const provideTimelineUi = provide([TimelineUi]);

export { TimelineUi } from "./timeline-ui.service.ts";
