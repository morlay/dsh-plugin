// `WebServer` 的**投影判据**（框架层红线④）：上游 `webServer` 有的一条不许缺、我们多的一条不许有。
//
// **判据不是 API，所以本文件不进发布面**：`src/index.ts` 不导出它（契约 `web-server.contract.ts` 才是面）。
// 上游面在这里靠**声明合并**取（`Context["webServer"]`，`@deepseek-ai/dsh-host-webserver` 给它加的），
// 而那段声明要靠下面这行空导入才进 program——发布出去的 `.d.mts` 里没有这条链，消费方解析不到。
// 空导入只为把上游的 `declare module` 扩展带进 program（运行期零边）：我们已声明的宿主侧
// `@deepseek-ai/dsh-api-remote-access` import 了那个包的类型，于是增强落在这个 program 里。
import type {} from "@deepseek-ai/dsh-api-remote-access";
import type { Context } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "../contract-coverage.ts";
import { WebServer } from "./web-server.contract.ts";

/** 上游 `webServer` 服务的面（契约 `WebServer` 是它的投影）。 */
type UpstreamWebServer = Context["webServer"];

/**
 * **这一层不投影**的上游成员（方向①的显式缺口）。
 *
 * 三条同一个理由：它们要的是上游那条 **index 渲染 + resource 轴**，而本仓装配里没有它的消费方，
 * 补一半比不补更危险——
 * - `collectIndexInjections`：要上游 `webserver/index-inject` 事件与 `IndexInjection` 表面（上游
 *   `frontend-static` / `webworker-runtime` 是它的消费者，两者都不在我们的装配里）；
 * - `renderIndex`：= `applyIndexTaps(renderIndexInjections(html, injections))`，依赖上面那条与上游
 *   `renderIndexInjections`；
 * - `readResource`：resource 型路由（`WebResourceRoute` / `WebResource`）整条不在 `route.types.ts` 里，
 *   单独补一个方法只能返回假 `Response`。
 *
 * 我们这条链的 index 由 `serve-static` 直接给静态文件（不跑注入表、不跑 tap），`applyIndexTaps` /
 * `tapIndex` 仍然照上游补齐（上游行可能调它们，缺了就是运行期 `undefined`）。
 */
type WebServerUnprojected = "collectIndexInjections" | "readResource" | "renderIndex";

/**
 * **签名窄化**（同样是显式缺口）：上游 `register` 收 `WebRoute | WebResourceRoute`，我们只收 handler 轴
 * 的 `WebRoute`。与上面三条同源——resource 轴整条不在本仓，把签名放宽只会接受一条没人实现的路由。
 */
type WebServerNarrowed = "register";

/** 方向①的完整缺口清单（缺成员 + 签名窄化）。 */
type WebServerGaps = WebServerUnprojected | WebServerNarrowed;

/**
 * **本形态自己的成员**（方向②的显式多出）：它们是实现细节，不是上游面。
 *
 * - `server`：底层 `http.Server`——`zephyr-dev` 的 vite 交接要把现成的 server 交给 vite 中间件；
 * - `routesOf`：装配收尾打印路由表——`zephyr-dev` 的 `client-modules` 与用例读它。
 *
 * 两者只有 `@morlay/zephyr-dev` 这条链在用（dev server 只在我们这一形态里跑）。dsh 形态下
 * `inject(WebServer)` 拿到上游实例，这两个成员在那里是 `undefined`——**不要**把新消费方引到它们上面；
 * 要做成跨形态能力就另立 `@Injectable` 契约（红线④）。
 */
type WebServerOwnImplementation = "routesOf" | "server";

/**
 * **类型窄化**（方向②的显式多出）：`port` 在契约上是 `number`，上游是 `number | undefined`。
 *
 * 窄得有据：两边都在**装配完成时**才对外读它——上游在 `[Service.init]` 里 listen，我们在 `onInit` 里
 * listen；装配完成之后读到的都是数字。代价是这条前提没有写进类型，`listen` 之前读会读到一个假的 `0`
 * （`getOrigin()` 就为这件事抛）。
 */
type WebServerNarrowedMembers = "port";

/** 方向②的完整显式清单：本形态成员 + 类型窄化 + 同一条 `register` 签名窄化（两个方向都会看到它）。 */
type WebServerOwnMembers =
  | WebServerOwnImplementation
  | WebServerNarrowedMembers
  | WebServerNarrowed;

/** 方向①（上游有、我们缺）：显式缺口见 {@link WebServerGaps}，其余成员一个不许少。 */
export type WebServerCovered = AssertTrue<
  AssertCoveredStrict<Omit<UpstreamWebServer, WebServerGaps>, WebServer>
>;

/** 方向②（我们多、上游没有）：显式多出见 {@link WebServerOwnMembers}，其余成员一个不许多。 */
export type WebServerNoExtra = AssertTrue<
  AssertCoveredStrict<Omit<WebServer, WebServerOwnMembers>, UpstreamWebServer>
>;
