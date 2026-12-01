// 宿主半的装配出口：一行。
import { provide } from "@morlay/zephyr";
import { TimelineDefault } from "./timeline.service.ts";

/**
 * 装 timeline 的宿主半（工具 / 命令 / 投影 / 定时报告）。
 *
 * 装配面要 `without(TimelineDefault)` 时按实现类定位，所以实现类也从这里出。
 * @returns provider 清单。
 */
export const provideTimeline = provide([TimelineDefault]);

export { TimelineDefault } from "./timeline.service.ts";
