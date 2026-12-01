import { provide } from "@morlay/zephyr";
import { UiResponsiveDefault } from "./ui-responsive.service.ts";

/** 响应式行：`useMediaQuery` / `useMobile` 的 owner（上游六个 client 行的 `inject` 前置）。 */
export const provideUiResponsive = provide([UiResponsiveDefault]);
