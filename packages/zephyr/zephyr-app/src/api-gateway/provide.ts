import { provide } from "@morlay/zephyr";
import { ApiGatewayDefault } from "./api-gateway.service.ts";
import { MuxServer } from "./mux-server.service.ts";
import { RemoteHandlersDefault } from "./remote-handlers.service.ts";
import { RemoteEventsSource } from "./remote-events.service.ts";

/**
 * 网关域的两份装配清单——**分开导出**，因为它们的运行时要求不同：
 *
 * - `provideMuxServer()`：`/api/remote.mux` 的 WebSocket 服务（握手 + 帧 + 分发），要 `web-server`
 *   （监听端口），只给真正起服务的装配面用；
 * - `provideApiGateway()`：纯 wire 面（方法路由表 `RemoteHandlers` + gateway 面 `ApiGateway` +
 *   转发事件源），不监听端口——测试与宿主半的 spec 用它，不必被迫拉起一个端口。
 */

/** `/api/remote.mux` 的 WebSocket 服务。 */
export const provideMuxServer = provide([MuxServer]);

/**
 * Remote 网关的纯 wire 面：方法路由表 + gateway 面 + **转发事件的来源**。
 *
 * 三段一条链：`ApiGatewayDefault` 是上游 `typertGateway` 的实现，`RemoteEventsSource` 往它上面登记
 * 事件源（`emit` 通知与 `waterfall` 请求都由它产帧）。自研组的 wire 入口**不在清单里**——它跟着
 * `RemoteHandlersDefault` 自己走（`onInit` 里挂 `/api` 的拦截器）：表与它的入口是一件事，拆成两行
 * 等于给每个装配点一次忘记装桥的机会。
 */
export const provideApiGateway = provide([
  RemoteHandlersDefault,
  ApiGatewayDefault,
  RemoteEventsSource,
]);
