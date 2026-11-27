import { configure, provide, type ProviderFeature } from "@morlay/zephyr";
import type { WebStartupConfig } from "./web-startup.contract.ts";
import { WebRuntimeService } from "./web-runtime.service.ts";
import { WebServerDefault } from "./web-server.service.ts";
import { WebStartupDefault } from "./web-startup.service.ts";

// `WebRuntimeService` 负责打印带 token 的 URL（dev 形态的入口提示）；它不挂前端静态产物。
export const provideWeb = provide([WebStartupDefault, WebServerDefault, WebRuntimeService]);

/**
 * 装配面给监听地址与端口：`provideWeb(configureWebStartup({ port }))`，或者对任意清单
 * `configureWebStartup({ port }).apply(list)`。
 *
 * 为什么不是让装配面自己 `configure(WebStartupDefault, …)`：实现类（`*Default`）不出主出口
 * （见 `src/index.ts` 的边界 1）。启动器（`zephyr dev` / `bootstrap.mjs`）与测试夹具因此都要这条口子，
 * 而它同时把「哪些值是部署值」写在签名上：只有 `host` / `port`。
 * @param config - 监听地址与端口；缺省项由 `WebStartupDefault` 补（`127.0.0.1:3080`）。
 * @returns 清单 feature（对不含 `WebStartupDefault` 的清单是空操作）。
 */
export function configureWebStartup(config: WebStartupConfig): ProviderFeature {
  return configure(WebStartupDefault, config);
}
