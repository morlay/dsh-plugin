# 宿主装配面（`@morlay/zephyr-app` 的入口形状与行边界）

状态：已实现——本包是**运行时**（宿主半 + 浏览器半），入口只出契约、`provideXxx` 与生产态的行；开发态（联邦路由、页面兜底、vite、换树）整体住 [`@morlay/zephyr-dev`](../../../zephyr-dev/README.md)。
范围：`packages/zephyr/zephyr-app/` 的宿主半（`src/{app-env,web,connection,api-gateway,api-remotes,remote,remote-access,typert,client-assets,dev-hmr,idle-guard,logger-exporter,credentials,setting*}/`）与它的出口形状（`.` / `./contract` / `./remote` / `./typert` / `./testing` / `./client`）。
非目标：联邦产物的构建规则（[客户端资源的联邦式预编译](./20261013-客户端资源的联邦式预编译.md)）、`/api` 前缀与 wire 载体（[connection 的 /api 前缀](./20261109-connection的api前缀.md)）、命令与四阶段（`zephyr-cli`）、开发运行时与产物形状（[开发构建与产物布局](../../../.agents/designs/20261113-开发构建与产物布局.md)）、浏览器半的渲染。
关联：[客户端资源的联邦式预编译](./20261013-客户端资源的联邦式预编译.md)、[开发构建与产物布局](../../../.agents/designs/20261113-开发构建与产物布局.md)、[ADR-不fork上游前端组件只做插槽扩展](../../../../../.agents/adrs/20261001-不fork上游前端组件只做插槽扩展.md)。

## 一、决定

| #   | 议题        | 决定                                                                                                                                                         | 一句话理由                                                                      |
| --- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| 1   | 入口形状    | 主出口只出契约 + `provideXxx` + 生产态行；服务实现（`*Default`）不进包根，测试走 `./testing`；浏览器半走 `./client`                                          | 宿主进程加载包入口时不能带进 CSS / React                                        |
| 2   | 依赖方向    | `zephyr-cli → zephyr-dev → zephyr-app → zephyr`，**单向**；本包不声明对 `zephyr-dev` 的依赖                                                                  | `pnpm -r` 的任务图成环就整体拒跑，假红最容易被读成工具坏了                      |
| 3   | 部署参数    | `AppEnv` 是唯一来源（`dataDir` / `profileDir` / `defaultWorkingDirectory` / `cacheDir` + `cacheDirOf`）；`process.cwd()` 只在 `AppEnvDefault` 构造里出现一次 | 部署值只有装配面知道；别处再读一次 cwd 就是同一事实两个来源                     |
| 4   | 路由        | `WebServer` 只记形状：`register`（prefix / exact）、`registerUpgrade`、`registerFallback`、`routesOf()`；语义归注册方                                        | 路由表是「谁接管了哪个前缀」的唯一事实                                          |
| 5   | 开发态三缝  | 三条**空契约**把 dev 的实现挡在包外：`ClientAssets`（前端资产 + 服务端变更源）、`DevHmr`（何时可以换树）、`IdleGuard`（多值：谁现在忙）                      | 运行时不需要构建器；同一包里混两套依赖，浏览器面就得靠 external 表硬挡 rolldown |
| 6   | remote 装载 | 清单由**提供者登记**（多值令牌 `RemoteDescriptor`，登记方交出 import），本包只给 `mountRemotes` 机制                                                         | 谁能解析那个说明符，谁提供 import——框架拼模块名一律解析不到                     |
| 7   | 生产态      | `productionProviders()` 只装静态投递与页面兜底（`StaticClientAssets` + `ServeStatic`），认的地址空间只有 `CLIENT_MODULES_PREFIX`                             | 产物里不该有构建器；`bootstrap.mjs` 是唯一的形态判断点                          |

## 二、现状事实

- **入口**：`src/index.ts`（契约 + `provideXxx` + `productionProviders` + `MuxServer` + `mountRemotes`）、`src/client/index.ts`（浏览器半）。`package.json` 的 `exports` 是 `.` / `./contract` / `./typert` / `./remote` / `./remote/decorators` / `./testing` / `./client` / `./client/remote` / `./client/app-boot/boot-page` / `./client/base.css`——**没有** `./node`、`./build`（随 T2 删掉了）。
- **`AppEnv`**：契约 `src/app-env/app-env.contract.ts`（`values` / `cacheDir` / `cacheDirOf(namespace)` / `profileManifest` / `defaultWorkingDirectory`），实现 `AppEnvDefault`（cwd 只读一次，`cacheDir = <dataDir>/cache`）。
- **`WebServer`**：`src/web/web-server.contract.ts`（令牌名 `webServer`，与上游同名）。`register` 的 `kind: "prefix" | "exact"`，fallback 单独一条（`routesOf()` 里记成 `kind: "fallback"`）；对**未注册**路径实现直接 destroy socket，所以 HMR 那条即使 handler 为空也必须注册。
- **`Connection`**：`src/connection/connection.service.ts`（`/api` 前缀 + 信任围栏，见[那份设计](./20261109-connection的api前缀.md)）；浏览器半 `src/client/connection/connection.service.ts` 自己实现（同源 HTTP + WebSocket）。
- **wire 面**：`src/api-gateway/`（`ApiGatewayDefault` 是 `typertGateway` 的实现、`MuxServer` 是 `/api/remote.mux` 的宿主半、`RemoteHandlersRpcBridge` 把自研组挂到上游 `/api` 通道）、`src/remote/`（`Remote` 契约 + `$mount`/`invoke`/`$on`/`$stream`/`publishNamespace`/`whenMounted`/`whenNamespace`）、`src/api-remotes/mount.ts`（`mountRemotes`）。
- **开发态住在 `zephyr-dev`**：`client-modules.service.ts`（`install()` 把 prefix → `Federation.serve`、fallback → `WebServe`、HMR 的空 upgrade 三条路由注册上，收尾打印 `routesOf()`，然后按登记的 descriptor 调 `mountRemotes`）、`http/serve.service.ts`、`internal/server-hmr.ts`、`devProviders()` / `startDev()`。
- **生产态**：`src/production.provide.ts` 的 `productionProviders({ clientModulesDir })` → `StaticClientAssets` + `ServeStatic`；`AppEnv` 不在这里装（由应用的清单装，两处都装会撞 `service "app-env" has been registered`）。

## 三、模块边界与接口

| 模块                                                    | 拥有（职责与不变量）                                               | 不拥有（明确排除）                                      | 依赖方向                          | 接缝 / 适配器                        |
| ------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------- | --------------------------------- | ------------------------------------ |
| `AppEnv`（`src/app-env/`）                              | 部署参数与派生路径的唯一来源（含缓存命名空间规则）                 | 端口与数据目录的**取值策略**（CLI 的 `CliMode` 给）     | 无                                | 契约 + `AppEnvDefault`；测试给值对象 |
| `WebServer`（`src/web/`）                               | http 宿主的启停、路由注册与快照                                    | 各前缀的语义（谁注册谁负责）                            | ← node http / `@hono/node-server` | 契约 + 实现；`routesOf()` 是方法     |
| `Connection`（`src/connection/`）                       | `/api` 前缀、信任围栏、准入放行、`createSharedFetchHandler` 的转交 | 认证实现；帧协议与 rpc 分派                             | ← 上游 `dsh-client-connection`    | 契约 + `fromCordis` 适配行           |
| wire（`src/{api-gateway,remote,api-remotes,typert}/`）  | 方法路由表、gateway 面、事件源、remote 装载机制                    | 具体业务组（归各自的域）                                | ← 上游 gateway / typert           | 契约 + `fromCordis` 适配行           |
| 三条空契约（`src/{client-assets,dev-hmr,idle-guard}/`） | 只声明缝：资产怎么出、何时可换树、谁忙                             | 任何开发态实现（vite、联邦、换树护栏都在 `zephyr-dev`） | 无                                | 契约；dev 实现由 `devProviders()` 给 |
| 生产态（`src/production.provide.ts`）                   | 静态目录投递 + 页面兜底的两行                                      | 构建（产物由 `zephyr build` 出）                        | ← `ClientAssets`                  | `productionProviders(options)`       |

**接口**：`provideWeb()` / `provideConnection()` / `provideApiGateway()` / `provideMuxServer()` / `provideTypert()` / `provideAppEnv()` 各返回 provider 清单；`WebServer.register` / `registerUpgrade` / `registerFallback` 各返回撤销函数；`mountRemotes(ctx, descriptors)` 返回逆序撤销函数。
不变量：撤销顺序与注册顺序相反；页面只由 fallback 接管；本包不 import `@morlay/zephyr-dev`（判据 `dev-deps-absent.spec.ts`）。

**深度**：删掉这一层，每个装配面都要自己决定「入口要不要带进 CSS / React」「部署值从哪来」「谁接管哪个前缀」「remote 什么时候挂」——这几条错一处就是白屏或 404，且都发生在启动期而不是编译期。

## 四、行为与边界

- 正常：装配面把 `provideXxx()` 拼成一份清单 → `bootstrapApplication` 按 `inject` 声明排序、逐行回填 → 各行的 `onInit` 注册路由 / 挂 remote。
- 错误：`AppEnv` 缺值不兜底 cwd 之外的东西；`WebServer` 对未注册路径 destroy socket（缺一条 HMR upgrade 的症状是 socket 直接断）。
- 生命周期：`onDispose` 逆序撤销自己注册的东西（路由、字典、remote 的 `$mount` 结果）。
- 形态：`AppEnv` 与路由的形状在 dev / prod 一样；差别只有「谁实现 `ClientAssets`」（dev 的 vite+联邦 vs prod 的静态目录）。

## 五、验收判据

| #   | 判据（Done when）                                                            | 测试面                                  | 证据（命令 / 用例名）                                                            |
| --- | ---------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------- |
| 1   | 路由注册即记录：prefix / fallback / upgrade 都出现在 `routesOf()`            | `WebServer`                             | `src/__tests__/webserver.spec.ts`                                                |
| 2   | `AppEnv` 的派生路径跟着覆盖走，`cacheDirOf` 只是拼一段命名空间               | `AppEnvDefault`                         | `src/__tests__/app-env-config.spec.ts`、`src/__tests__/cache-namespaces.spec.ts` |
| 3   | 生产态只投递静态目录（不认 `/@fs`、不认 vite）                               | `StaticClientAssets` / `ServeStatic`    | `src/__tests__/static-client-assets.spec.ts`                                     |
| 4   | 本包不依赖开发运行时（`dependencies` 里没有 vite / chokidar / lightningcss） | 清单                                    | `src/__tests__/dev-deps-absent.spec.ts`                                          |
| 5   | 一份 descriptor 两边都能挂（上游 `$mount` 与我们的 `Remote` 同形）           | `remoteDescriptorsOf` / `Remote.$mount` | `src/__tests__/remote-descriptor-portability.spec.ts`                            |
| 6   | 只装 bundle 自身也能起来（不依赖宿主补件）                                   | `mountBundleAlone`（`./testing`）       | `packages/dsh-bundle/*/src/__tests__/self-sufficiency.spec.ts`                   |

命令：`pnpm exec vitest run packages/zephyr/zephyr-app`（从仓库根）。

## 六、取舍

- 不做 Module 容器 / `imports`：装配只有 provider 清单，依赖只有 `inject`。
- 不从包门面导出服务实现：`XxxDefault` 是装配内部的东西，测试走 `./testing`。
- 不让 `WebServer` 认识任何前缀语义：注册面只记形状，语义归注册方。
- 不在 `AppEnv` 里读环境变量：部署值由 CLI 的 `CliMode` 给。
- 不把开发态实现留一个「也在本包但可选」的分支：那是同一个入口的第二种形态，靠三条空契约挡住更便宜。

## 七、不做与已知债

- 不实现 `/api` 的 wire 语义（归上游 `api-gateway` 与 `ConnectionDefault`，见[它的设计](./20261109-connection的api前缀.md)）。
- 不做浏览器半的渲染与槽位（归渲染器与各 client 行）。
- `Remote.upstream` 声明了但生产实现给空对象（只有 `./testing` 的 `LocalRemote` 兑现它）：见[扩展必须能在两套装配里跑](./20261126-扩展必须能在两套装配里跑.md)的「未收口的契约成员」。
