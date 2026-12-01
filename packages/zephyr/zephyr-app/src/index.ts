// **host 入口**（`@morlay/zephyr-app`）：宿主装配所需的契约与装配函数，仅此而已。
export * from "./home-paths.ts";
// TOML 的**通用**读写面（三处消费方共用一份编码规则：null 哨兵、多行、坏文本口径）。
// 与 `home-paths` 同一形状：只做「文本 ↔ 对象」，不给路径、不读环境。
export * from "./toml.ts";

//
// 三条边界：
// 1. **服务实现（`*Default`）不从这里出** —— 它们是装配内部的东西，测试走 `./testing`；
// 2. **开发态的一切不从这里出** —— `Federation` / `ClientModules` / `ViteHandoff` / 页面兜底
//    都是开发运行时的事，住开发运行时那个包；这里只有**三条空契约**（`ClientAssets` / `DevHmr` / `IdleGuard`）；
// 3. **浏览器半不从这里出** —— 见 `./client`（宿主进程加载包入口时不能带进 CSS/React）。
//
// 装配单位是 **provider 清单**：每个域导出一个 `provideXxx(...features)`，装配面只写
// `providers: [...provideXxx()]`（没有 `imports`、没有 Module 容器）。
export { AppEnvDefault } from "./app-env/app-env.service.ts";
export { provideAppEnv } from "./app-env/provide.ts";
// 装配层自己的契约（DI 核心不认识它们）：部署参数、wire 路由表、凭证、契约覆盖判据。
export * from "./app-env/app-env.contract.ts";
export * from "./api-gateway/remote-handlers.contract.ts";
export * from "./credentials/credentials.contract.ts";
export type {
  AssertCoveredStrict,
  AssertTrue,
  AssertWireFace,
  MismatchedWireMembers,
  Unassignable,
  Uncovered,
} from "./contract-coverage.ts";
// 三条**空契约**：前端资产怎么出、开发态何时换树、换树前谁还算忙。**只声明、不含实现**——
// dev 的实现住在开发运行时那个包；prod 的实现是静态目录投递（`StaticClientAssets`，不引构建链）。
export * from "./client-assets/client-assets.contract.ts";
export * from "./dev-hmr/dev-hmr.contract.ts";
export * from "./idle-guard/idle-guard.contract.ts";
export { provideApiGateway } from "./api-gateway/provide.ts";
export { RemoteQuestions, type ScopedAgentRef } from "./api-gateway/remote-questions.contract.ts";
export { provideMuxServer } from "./api-gateway/provide.ts";

export { RemoteHandlersDefault } from "./api-gateway/remote-handlers.service.ts";
export { MuxServer } from "./api-gateway/mux-server.service.ts";
export { provideConnection } from "./connection/provide.ts";
export { provideLoggerExporter } from "./logger-exporter/provide.ts";
export { provideRemoteAccess } from "./remote-access/provide.ts";
export { RemoteAccess } from "./remote-access/remote-access.contract.ts";
export { provideTypert } from "./typert/provide.ts";
export { configureWebStartup, provideWeb } from "./web/provide.ts";
// **生产态**的装配行（`bootstrap.mjs` 调它）：静态目录投递。不引开发运行时那个包。
export { productionProviders, type ProductionOptions } from "./production.provide.ts";
export { StaticClientAssets } from "./client-assets/static-client-assets.service.ts";
export { ServeStatic } from "./web/serve-static.service.ts";
export * from "./connection/contract.ts";
export * from "./connection/client.contract.ts";
export * from "./remote/remote.contract.ts";
export * from "./api-remotes/remote-descriptor.contract.ts";
// remote 的**装载机制**（按提供者登记的清单逐个 `$mount`）：它只认 `Remote` 的 `$mount`，
// 是运行时事实，所以留在本包；开发运行时的路由装配是它的消费方。
export { mountRemotes, type RemotesContext } from "./api-remotes/mount.ts";
export * from "./remote/remote-result.ts";
export * from "./remote-access/remote-access.contract.ts";
export * from "./typert/typert.contract.ts";
export * from "./typert/gateway.contract.ts";
// **显式命名导出，不用 `export *`**：这个契约的投影判据（`*Covered` / `*NoExtra`）住在同目录的
// `web-server.coverage.ts`，不该进公共 barrel；具名导出让「往契约文件加一个导出」必须改这一行。
export { WebServer, type HttpHost, type RegisteredRoute } from "./web/web-server.contract.ts";
export * from "./web/web-startup.contract.ts";
// 设置项的**注册机制**：schema 注册表 + `@Setting` 装饰器。各域用它注册自己的设置项，
// setting 包只留数据面（`settings.toml` 的读写）。
export * from "./setting.contract.ts";
// 两个**具体设置项**：`ui-theme` 的 schema 与「开发者工具」偏好（`ui-settings` 命名空间）。
export * from "./ui-theme-schema.service.ts";
export * from "./ui-settings-preferences.service.ts";
export * from "./setting-schema.service.ts";
// `Setting` 装饰器与 `settingRow` 模板属**设置机制的使用方**，已搬到 `@morlay/dsh-setting`；
// 这里只留注册表（`SettingSchema`，本包自己的 ui 也在用）。
