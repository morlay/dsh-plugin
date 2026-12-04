import { configure, provide, type ProviderFeature } from "@morlay/zephyr";
import type { WebStartupConfig } from "./web-startup.contract.ts";
import { WebRuntimeService } from "./web-runtime.service.ts";
import { ApiTiming } from "./api-timing.service.ts";
import { WebServerDefault } from "./web-server.service.ts";
import { WebStartupDefault } from "./web-startup.service.ts";

// `WebRuntimeService` 负责打印带 token 的 URL（dev 形态的入口提示）；它不挂前端静态产物。
//
// 日志两层跟着 web 面走：`OtelLogger`（sdk-logs provider）→ `Logger`（转发层）。请求行与首字节/首帧计时
// 都写这一条流；`logger-exporter` 把 cordis 的 `ctx.logger` 也接到同一层（它按 `inject.optional` 取，
// 装配没装这一行时自己跳过）。
export const provideWeb = provide([
  WebStartupDefault,
  WebServerDefault,
  WebRuntimeService,
  ApiTiming,
  // 日志两层**只在 `provideLoggerExporter()` 注册一次**：令牌表不去重，两处都列会抛
  // `service "otelLogger" has been registered`。需要日志的装配把那份清单一起装上。
]);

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
