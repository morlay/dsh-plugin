# connection 的 /api 前缀：前缀与准入归我们，wire 载体归上游

状态：已实现——`/api` 前缀（含信任围栏与准入）由 `ConnectionDefault` 挂；`/api` 上的 rpc 分派与 `/api/remote.mux` 的 upgrade 分别归上游 `api-gateway` 与自研 `MuxServer`。
范围：`packages/zephyr/zephyr-app/src/connection/connection.service.ts`（`ConnectionDefault`）、`src/api-gateway/{api-gateway,mux-server,remote-handlers.rpc-bridge}.ts`、`src/client/connection/connection.service.ts`。
非目标：认证的实现（上游 `browser-auth`）、`connection` 服务本身的语义、帧协议的字节层。
关联：[设计 宿主装配面](./20261022-client-modules-重写.md)、[ADR-不fork上游前端组件只做插槽扩展](../../../../../.agents/adrs/20261001-不fork上游前端组件只做插槽扩展.md)。

## 一、决定

| #   | 议题              | 决定                                                                                                                                                      | 一句话理由                                                                                                          |
| --- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1   | wire 载体谁实现   | **帧协议、分派、事件流、答复、附件、错误 details 都归上游**：`ApiGatewayDefault` 就是上游 `api/gateway` 的适配行                                          | 自研载体每遇一个「不是 Remote 方法」的端点就得补一次（`$events/result` 就是这么漏的）                               |
| 2   | `/api` 前缀谁挂   | `ConnectionDefault` 自己 `register({ kind: "prefix", path: "/api" })`，把请求交给 `connection.createSharedFetchHandler("/api")`                           | 上游那个共享分派器只组合路由，不挂 HTTP；前缀与准入是载体的事                                                       |
| 3   | 准入              | 前缀 handler 里调**上游自己的** `connection.admit(trustRequestOf(req))`：`rejection` 就只写状态码，否则把它的 `peer` 一路带进分派                         | HTTP 的 peer 必须与 WS 事件流用的是**同一个实例**——换成自己造的身份，`$events/result` 会被判成「另一个 Peer」的答复 |
| 4   | 本机免认证        | shadow 上游实例的 `admit`：只把 `{ rejection: 401 }` 换成 `{ peer: browserPeer }`；`403` 与已认证凭据原样返回                                             | 403 是 Host / Origin 信任检查（挡别的站点借道本机端口），不是认证；本机部署不设认证                                 |
| 5   | 围栏的位置        | 在 `/api` 前缀的 handler 里、拿 node 的 `req` 组 `ConnectionTrustRequest`                                                                                 | `Request` 构造会丢掉 `origin` / `sec-*` / `host`（forbidden header），围栏挪进 fetch 桥就永远看不见它们             |
| 6   | 共享 rpc 通道     | `connection.rpc` 换成**可叠加**的注册面（`shareRpcChannels`）：一条物理拦截器、按注册顺序取第一个命中项                                                   | 上游一条通道只容一个物理拦截器（第二个直接抛），而 `/api` 上有两个贡献方：上游 typert 端点与自研组                  |
| 7   | `/api/remote.mux` | upgrade 归**自研 `MuxServer` 行**（协议实现仍是上游 `RemoteStreamMuxServer` 的类，分派点从构造参数注入）；交给上游的 `webServer` 只是空 `registerUpgrade` | 两家都挂时先注册先赢，自研路由表的流式端点（`registerStream`）就永远等不到 open                                     |
| 8   | 请求体            | 整份缓冲后再交给上游 fetch 面                                                                                                                             | 上游登记的 fetch 路由都是 `buffered`；流式那条走 upgrade，不经过这里                                                |
| 9   | `generation`      | 浏览器半的 `generation` 恒可读（未连接时给 `{ id: 0, host }` 兜底）                                                                                       | 上游 `ClientRemoteService` 的宿主面无条件读它的快照，未连接时一渲染就炸                                             |

## 二、现状事实

- **前缀常量**：`API_PREFIX = "/api"`（`connection.service.ts`），与上游 `createSharedFetchHandler(API_PATH)` 的 `API_PATH` 同值。
- **`mountFetchRoutes`**：注册一条 prefix；handler 先 `connection.admit(...)`（`401` → 401、`403` → 403，两者都只写状态码与一行文本、不进分派），再 `bridgeFetch`：node 请求 → `Request`（`duplex: "half"`，体已缓冲）→ `face.fetch(request, peer)` → 写回状态与头。单条失败只记 error 并回 500，不把宿主带走。
- **`admitLocalPeer(instance, logger)`**：`Object.defineProperty` 在实例上 shadow `admit`（原型方法），`WeakSet` 保证幂等。上游缺 `admit` / `browserPeer` 时留一条 warn。
- **`shareRpcChannels(instance, logger)`**：把 `rpc` 定义成自有属性（原型 getter 每次读都给新对象），`intercept("/api", …)` 变成往清单里登记；物理拦截器按清单找第一个命中的 handler。必须装在上游首次注册之前。
- **`ApiGatewayDefault`**：`mount(ctx, undefined, { webServer: NO_UPGRADE, connection, typert, remoteAccess })`——`remoteAccess` 显式给 `undefined` 表示「本装配没有它」；`mount` 之后把 `dispatchWire` 补到上游实例上（转发它私有的 `dispatchRpc`），供 `MuxServer` 使用。
- **`MuxServer`**：`/api/remote.mux` 的宿主半。协议（心跳、`permessage-deflate`、uplink 窗口、帧协议、peer 绑定）用上游 `RemoteStreamMuxServer`，只把分派点换成「自研路由表的流式端点 → 上游 `wireStream.open`」。
- **`RemoteHandlersRpcBridge`**：自研 `@RemoteGroup` 的 **unary** 端点挂到上游共享 `/api` 通道（`handlers.has(endpoint)` 认领；`registerStream` 的端点不放行，它们的入口在 mux 上）。
- **浏览器半**：`ClientConnectionDefault` 自己实现（同源 HTTP + WebSocket；`rpc.open` 走 fetch），`generation` 在每次 `open` 时换代、快照身份在两次换代之间稳定。
- **`generation`**：契约 `src/connection/client.contract.ts` 的 `generation: { getSnapshot, subscribe }`。

## 三、模块边界与接口

| 模块                      | 拥有（职责与不变量）                                                                                | 不拥有（明确排除）                               | 依赖方向                                                                                   | 接缝 / 适配器                                   |
| ------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| `ConnectionDefault`       | `/api` 前缀的注册与撤销、信任围栏与准入、HTTP ↔ 共享分派器的转交、`admit` 的 401 放行、rpc 共享通道 | 认证实现；帧协议与 rpc 分派                      | ← 上游 `dsh-client-connection`、`WebServer`、`Logger`                                      | `fromCordis(Connection, HostConnection)` 适配行 |
| `ApiGatewayDefault`       | 上游 gateway 的装配面（`typertGateway` 的实现）+ `dispatchWire` 的挂载                              | 准入判定（归 `connection` 那一行）；upgrade 归属 | ← 上游 `dsh-api-gateway`、`Connection`、`Typert`、`RemoteAccess`                           | `fromCordis(TypertGateway, ApiGatewayPlugin)`   |
| `MuxServer`               | `/api/remote.mux` 的 upgrade、帧与分派的接线                                                        | 协议字节层（上游 `RemoteStreamMuxServer`）       | ← 上游 `dsh-api-gateway/src/stream-server.ts`、`Connection`、`RemoteHandlers`、`WebServer` | 契约 + `provideMuxServer()`                     |
| `RemoteHandlersRpcBridge` | 自研组的 unary 端点在上游 `/api` 通道上的认领                                                       | 流式端点（走 mux）；准入                         | ← `Connection`、`RemoteHandlers`                                                           | `provideApiGateway()` 里的一行                  |
| `bridgeFetch`             | 请求体缓冲、URL 还原、响应写回                                                                      | 路由匹配与准入（归上游分派器与 `admit`）         | 无                                                                                         | 纯流程，可单测                                  |

**接口**：`ConnectionDefault` 对外只是 `Connection` 契约；路由记录出现在 `WebServer.routesOf()` 里——`kind: "prefix"`、`path: "/api"` 一条（归我们），`kind: "upgrade"`、`path: "/api/remote.mux"` 一条（归 `MuxServer`，装了它才有）。
不变量：`/api` 只有一条 prefix；`/api/remote.mux` 只有一条 upgrade（装配面决定所有者）；`onDispose` 撤销自己那一条。

## 四、行为与边界

- 正常：`/api/<端点>` 命中上游 exact 路由 → 200；命中 rpc 拦截（上游 typert 端点或自研组）→ 200 的 `server-response`；两者都没有 → 上游回 404。
- 准入：无凭据的本机页面请求按 `browserPeer` 进分派；Host 不是本机、或 `Origin` / `sec-fetch-site` 表明跨站 → 403。
- 错误：分派抛错 → 记 `[connection] /api 的 fetch 分派失败`，未发头时才回 500。
- 取消：`onDispose` 调 `disposeApi`（`webServer.register` 的撤销函数）。
- 并发：共享通道的清单按注册顺序判命中；同一路径不会被注册两次（上游对第二个物理拦截器直接抛）。

## 五、验收判据

| #   | 判据（Done when）                                                       | 测试面                     | 证据（命令 / 用例名）                                                               |
| --- | ----------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------- |
| 1   | 不交真 `webServer` 时上游不注册 `/api/remote.mux`（upgrade 归自研那条） | 装配级（`WebServer`）      | `src/__tests__/api-gateway.spec.ts`「不交 webServer：上游不再注册 /api/remote.mux」 |
| 2   | `admit` 的 401 放行、403 与已认证凭据原样返回、缺面只 warn              | `admitLocalPeer`（假上游） | `src/connection/__tests__/connection-admit.spec.ts`（4 条）                         |
| 3   | `/api` 的 HTTP 请求先过 Host / Origin 信任围栏（跨站 Origin 回 403）    | 真 HTTP + `WebServer`      | `api-gateway.spec.ts`「`/api` 的 HTTP 请求先过 Host / Origin 信任检查」             |
| 4   | `$events/result` 走上游 wire 分派（不是 Remote 方法）                   | 真装配 + 真 transport      | `api-gateway.spec.ts`「$events/result 走上游 wire 分派」                            |
| 5   | 自研组的 unary 端点在上游通道上认领到                                   | `RemoteHandlersRpcBridge`  | `src/api-gateway/__tests__/remote-handlers-rpc-bridge.spec.ts`                      |
| 6   | 装配面不装 `MuxServer` 时 dev 的换树行照样装得上（传输层判据缺席）      | `DevHmr` 契约              | `zephyr-dev` 的 `src/__tests__/server-hmr.spec.ts`                                  |

命令：`pnpm exec vitest run packages/zephyr/zephyr-app`。

## 六、取舍

- 否掉「继续自己实现 wire 载体」：上游那份已经覆盖帧协议、事件流、答复与附件，自研那份每遇到一个非 Remote 端点就要补一次。
- 否掉「把真 `webServer` 交给上游 gateway」：它会自己注册同一条 upgrade，与自研 `MuxServer` 抢分派点（先注册先赢），流式端点因此没有 wire 入口。
- 否掉「在 fetch 桥里做准入」：`Request` 构造过滤 forbidden header（`origin` / `sec-*` / `host`），围栏只能落在 node 的 `req` 上。
- 否掉「删掉自研 `MuxServer`」：自研路由表的流式端点要靠它接分派。

## 七、不做与已知债

- 不做「删掉上游 `RemoteStreamMuxServer` 的依赖」：协议实现换回上游的类是本设计的核心，删掉等于重写一份。
- 不实现认证：缺认证那一档由 `admit` 的 shadow 放行。

## 八、开放问题

- `admit` 的 shadow 依赖上游「`admitConnection` / `requestRejection` 都经 `this.admit`」这一实现事实；上游若改成各自直判，放行就只覆盖一部分入口。
- `dispatchWire` 转发的是上游**私有**方法 `dispatchRpc`：上游改名或改签名时，这条转发会在装配期抛（`onInit` 里 fail loud），不会静默。
