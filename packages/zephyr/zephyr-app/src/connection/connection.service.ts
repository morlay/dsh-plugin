// host 侧的连接面：我们的契约只有**传输**。上游的实现（认证注册表 + 连接服务）由本行**显式** `new`：
// 走它的 `apply` 会把服务注册推迟到上游自己的 `ctx.inject` 回调之后（0.2.3），本行就拿不到实例。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ConnectionAuthentication,
  HostConnectionService,
} from "@deepseek-ai/dsh-client-connection";
import type {
  ConnectionRpcEndpointMatcher,
  ConnectionRpcHandler,
  ConnectionTrustRequest,
  PeerAdmission,
  PeerScope,
} from "@deepseek-ai/dsh-client-connection";
import {
  inject,
  Injectable,
  kFace,
  Logger,
  type Context,
  type OnDispose,
  type OnInit,
} from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { isObjectLike, propertyOf } from "@morlay/zephyr-app/contract";
import { WebServer } from "../web/web-server.contract.ts";
import { Connection } from "./contract.ts";

/**
 * 值的形状判据：本行 mount 出来的上游连接面。
 *
 * 要两个真能用的成员（`admit` / `createSharedFetchHandler`）：这是下面每一处转发的前提。
 * @param value - `mount` 的返回值（装配器给的 `unknown`）。
 * @returns 是不是上游连接服务。
 */
function isHostConnectionService(value: unknown): value is HostConnectionService {
  return (
    isObjectLike(value) &&
    typeof Reflect.get(value, "admit") === "function" &&
    typeof Reflect.get(value, "createSharedFetchHandler") === "function"
  );
}

/**
 * 取本行 mount 出来的上游连接面；形状不对**当场抛**（后面每一处转发都靠它）。
 * @param value - `mount` 的返回值。
 * @returns 上游连接服务。
 * @throws 上游没给出期望的连接面。
 */
function hostConnectionOf(value: unknown): HostConnectionService {
  if (!isHostConnectionService(value))
    throw new TypeError("[connection] mount 出来的不是上游连接服务（缺 admit / createSharedFetchHandler）");
  return value;
}

/**
 * `kFace` 上挂的上游实例（壳转发的前提）。
 * @param value - 读到的值。
 * @returns 能不能当契约面用。
 */
function isConnectionFace(value: unknown): value is Connection {
  // **只看成员在不在，不读值**：壳上的 `admit` / `fetch` 是 getter（转发给 mount 出来的上游），
  // 读一次就会触发转发本身——那是「两个入口都要能用」这条设计的一部分，不是这里的判据。
  return isObjectLike(value) && "admit" in value && "fetch" in value;
}

/**
 * 一个实例上的 `rpc` 注册面（两个成员都在才算）。
 * @param value - 上游连接实例。
 * @returns 注册面，或 `undefined`。
 */
function rpcRegistryOf(value: unknown): RpcRegistry | undefined {
  const rpc = propertyOf(value, "rpc");
  return isRpcRegistry(rpc) ? rpc : undefined;
}

/**
 * `rpc` 注册面的形状判据（两个注册口都在才算：缺一个就装不了共享通道）。
 * @param value - 反射读到的值。
 * @returns 是不是注册面。
 */
function isRpcRegistry(value: unknown): value is RpcRegistry {
  return (
    isObjectLike(value) &&
    typeof Reflect.get(value, "handle") === "function" &&
    typeof Reflect.get(value, "intercept") === "function"
  );
}

/** `/api` 那一层的前缀（与上游 `createSharedFetchHandler(API_PATH)` 的 `API_PATH` 同值）。 */
const API_PREFIX = "/api";

/**
 * 上游的共享 fetch 分派器（`createSharedFetchHandler("/api")` 的产物）。
 *
 * 它不是我们的契约——我们只**转交**：谁往 `connection.fetch` 注册了 exact 路由
 * （上游 `ui-deliverables` 的四条交付物路由就是这么注册的），就该有人把 HTTP 请求喂给它。
 */
interface HostFetchHandler {
  readonly fetch: (request: Request, peer: unknown) => Promise<Response>;
}

/** 上游 `connection.rpc` 的两个注册面：`intercept` 是**共享**通道，一条通道只有一个物理拦截器。 */
interface RpcRegistry {
  readonly handle: (channel: string, handler: ConnectionRpcHandler) => () => Promise<void>;
  readonly intercept: (
    channel: "/api",
    matches: ConnectionRpcEndpointMatcher,
    handler: ConnectionRpcHandler,
  ) => () => Promise<void>;
}

/**
 * `new Request` 的初始化面：node 的 fetch 对**流式**请求体要求声明 `duplex`，而 `RequestInit` 里没有这一项。
 */
interface RequestInitWithDuplex extends RequestInit {
  readonly duplex?: "half";
}

/** 共享通道上的一个拦截项：认领哪些端点、认领之后怎么处理。 */
interface RpcInterceptorEntry {
  readonly matches: ConnectionRpcEndpointMatcher;
  readonly handler: ConnectionRpcHandler;
}

/** 一条共享通道：拦截项清单，加上它**唯一**那个物理拦截器的注销函数。 */
interface SharedRpcChannel {
  readonly entries: RpcInterceptorEntry[];
  dispose: (() => Promise<void>) | undefined;
}

/**
 * 上游的信任围栏（`connection.requestRejection`）：Host / Origin 不是本机就给状态码。
 *
 * 围栏只认**原始请求头**——`Request` 构造会把 `origin` / `sec-*` / `host` 这些 forbidden header
 * 丢掉，所以这一层必须在 node 的 `req` 上做，不能挪进 fetch 桥。
 */

/**
 * 上游 `HostConnectionService` 的子类：唯一目的是把 `trustedHosts` 固定成 `[]`。
 *
 * `fromCordis` 的 Service 分支按 `(ownerCtx, effectiveConfig)` 构造上游类，而 `HostConnectionService`
 * 的第二参是 `trustedHosts` 而不是 config（传 config 进去它会 `undefined.some`）。这一层把签名收成
 * 一个参数，`fromCordis` 传进来的第二参被忽略。
 */
class HostConnection extends HostConnectionService {
  /** @param ctx - 装这一行的 ctx（`fromCordis` 的 deps 代理）。 */
  constructor(ctx: Context) {
    // 上游构造里 `this.authentication = ctx['connection.authentication']`（严格读）：注册表要先在。
    // `super` 之前建它不碰 `this`，是合法的。
    void new ConnectionAuthentication(ctx);
    super(ctx, []);
  }
}

@Injectable()
export class ConnectionDefault
  extends fromCordis(Connection, HostConnection)
  implements OnInit, OnDispose
{
  private readonly logger = inject(Logger);

  private readonly webServer = inject(WebServer);

  /** `/api` 前缀的注销函数（`onDispose` 里调）。 */
  private disposeApi: (() => void) | undefined;

  /**
   * **壳转发**：契约的五个成员都转发给 `mount` 出来的上游实例。
   *
   * 为什么要转发：本行与 `WebServerDefault` 互为依赖环（它必需我们、我们可选它），而
   * `orderByDependencies` 对环**保持原序** ⇒ 环的进入点决定谁先 mount；后 mount 的一方从令牌表里
   * 拿到的是**壳**（适配行实例），不是这里 mount 完成的上游 face。转发之后两种入口都拿得到可用面
   * （症状对照：`connection.admit is not a function` → 500 空正文）。
   * @returns 上游实例。
   * @throws 还没 `mount`：读它的是装配顺序错误的消费方。
   */
  private get face(): Connection {
    // `kFace` 是适配行挂上游实例的那个 symbol 键（`fromCordis` 写的），按 symbol 读而不是按字段读。
    const face = Reflect.get(this, kFace);
    if (!isConnectionFace(face)) {
      throw new Error(
        "connection 还没 mount 完：读它的是装配顺序错误的消费方（环里的另一方要先 mount）",
      );
    }
    return face;
  }

  get rpc(): Connection["rpc"] {
    return this.face.rpc;
  }

  get fetch(): Connection["fetch"] {
    return this.face.fetch;
  }

  /**
   * 准入（upgrade 与 `/api` 前缀共用同一次判定）。
   * @param request - 信任围栏要的请求头。
   * @returns 放行的 peer，或拒绝状态。
   */
  admit(request: ConnectionTrustRequest): PeerAdmission {
    return this.face.admit(request);
  }

  /**
   * `/api` 前缀的共享分派器（exact 路由优先、其次 rpc 拦截器、都没有时 404）。
   * @param channel - 共享通道。
   * @returns fetch 处理面。
   */
  createSharedFetchHandler(channel: "/api"): ReturnType<Connection["createSharedFetchHandler"]> {
    return this.face.createSharedFetchHandler(channel);
  }

  /**
   * `mount` 拿到上游实例后，把两条补丁与 `/api` 前缀显式装好。
   *
   * `webServer` 是我们的外部依赖：上游按 `webServer` 这个名字读 carrier（信任围栏拿 host / protocol），
   * 所以作为 deps 交进去。
   */
  async onInit(ctx: Context): Promise<void> {
    const connection = hostConnectionOf(
      await this.mount(ctx, undefined, {
        webServer: this.webServer,
      }),
    );
    // 壳转发里只有 `browserPeer` 不走 `face` 那个 getter：上游 `HostConnection` 把它声明成**字段**，
    // 类内既不能 accessor 覆写（TS2611）也不能重声明（TS2612）——直接在 mount 之后拷过来。
    Reflect.set(this, "browserPeer", connection.browserPeer);
    // 两条补丁**在任何 `rpc.intercept` 之前**装上：一条通道只容一个物理拦截器（上游对第二个直接抛）。
    shareRpcChannels(connection, this.logger);
    admitLocalPeer(connection, this.logger);
    // **fetch 表的 HTTP 面**：上游 `ui-deliverables` 之类的行把 HTTP 路由注册进 `connection.fetch`，
    // rpc 面则由 `api-gateway` 的 `rpc.intercept('/api', …)` 接管，但两条都只是表——把 HTTP 请求喂进去的
    // `/api` 前缀归载体，就是这一段（exact 路由优先、其次 rpc 拦截器、都没有时上游自己回 404）。
    // 少了这段，四条交付物路由在浏览器里永远是 404，而装配期一切正常。
    const shared = connection.createSharedFetchHandler(API_PREFIX);
    this.disposeApi = this.mountFetchRoutes(shared, connection);
  }

  /**
   * 把 `connection.fetch` 的表挂到 HTTP 宿主上。
   *
   * 只做转交：URL 与请求体原样过去，`Response` 原样回来。表里没注册的路径由上游自己回 404，
   * 这里不额外区分（多一层判断只会让「404 是没注册还是没数据」更难分）。
   *
   * **先过信任围栏**：上游的 `createSharedFetchHandler` 不做准入（它假定载体已经准入过），
   * 而 `rpc.intercept('/api', …)` 让整个 rpc 面从这条前缀可达——不查就是任何网页都能读写本机宿主。
   * @param face - 上游的共享 fetch 分派器。
   * @param trust - 上游的信任围栏（拿不到时只留 warn，不静默降级成"谁都放行"的假象）。
   * @returns 注销函数。
   */
  private mountFetchRoutes(face: HostFetchHandler, connection: HostConnectionService): () => void {
    return this.webServer.register({
      kind: "prefix",
      path: API_PREFIX,
      handler: async (req, res) => {
        // 准入与取 peer 是同一次判定：HTTP 的 peer 必须与 WS 事件流用的是**同一个实例**，
        // 否则 `$events/result` 会被上游判成「另一个 Peer」的答复。
        const admission = connection.admit(trustRequestOf(req));
        if ("rejection" in admission) {
          const rejection = admission.rejection;
          res.writeHead(rejection, { "content-type": "text/plain; charset=utf-8" });
          res.end(rejection === 401 ? "unauthorized" : "forbidden");
          return;
        }
        const peer = admission.peer;
        try {
          await bridgeFetch(req, res, face, peer);
        } catch (error) {
          // 单条请求失败不该把宿主带走：与 vite 那条转发同一个口径。
          this.logger.error("[connection] /api 的 fetch 分派失败：%s", String(error));
          if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
          if (!res.writableEnded) res.end("connection.fetch 处理失败\n");
        }
      },
    });
  }

  async onDispose(): Promise<void> {
    this.disposeApi?.();
    this.disposeApi = undefined;
  }
}

/**
 * 一条 node:http 请求 → WHATWG `Request` → `connection.fetch` → 写回 node 响应。
 *
 * 请求体**整份缓冲**：上游登记的 fetch 路由都是 `requestBody: "buffered"`；流式那条走的是
 * `/api/remote.mux` 的 upgrade，不经过这里。
 * @param req - node 请求。
 * @param res - node 响应。
 * @param face - 上游 fetch 面。
 */
/**
 * node 请求（HTTP 或 upgrade）→ 上游的信任请求面（`admit` 的入参）：载体原样，header 表 / 方法 / 目标 / socket。
 * @param req - node 请求。
 * @returns 上游 `ConnectionTrustRequest`。
 */
export function trustRequestOf(req: IncomingMessage): ConnectionTrustRequest {
  return { headers: req.headers, method: req.method, url: req.url, socket: req.socket };
}

async function bridgeFetch(
  req: IncomingMessage,
  res: ServerResponse,
  face: HostFetchHandler,
  peer: unknown,
): Promise<void> {
  const method = req.method ?? "GET";
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else headers.set(name, value);
  }
  const body = method === "GET" || method === "HEAD" ? undefined : await readAll(req);
  const url = "http://" + (req.headers.host ?? "127.0.0.1") + (req.url ?? "/");
  const init: RequestInitWithDuplex = {
    method,
    headers,
    ...(body === undefined ? {} : { body, duplex: "half" }),
  };
  const request = new Request(url, init);
  const response = await face.fetch(request, peer);
  const outHeaders: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    outHeaders[name] = value;
  });
  res.writeHead(response.status, outHeaders);
  if (method === "HEAD" || response.body === null) {
    res.end();
    return;
  }
  res.end(Buffer.from(await response.arrayBuffer()));
}

/**
 * 读完请求体（`buffered` 路由要的形态）。
 *
 * 返回 `Uint8Array<ArrayBuffer>` 而不是 `Buffer`：`Buffer<ArrayBufferLike>` 与 `BodyInit` 里的
 * `BufferSource`（`ArrayBufferView<ArrayBuffer>`）对不上，`new Request(url, { body })` 会编不过。
 * 代价是拼完再拷一次（请求体是 API 负载，量级很小）。
 * @param req - 原始请求。
 * @returns 请求体字节。
 */
async function readAll(req: IncomingMessage): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * 把上游 `admit` 的「缺认证」一档放行成本机界面通道的 peer。
 *
 * 上游把准入拆成两条判据：Host / Origin 不信任给 `403`，缺凭据给 `401`。本机部署不设认证，
 * 只把 `401` 换成上游自己那份浏览器 owner peer；`403` 与已认证凭据的结果原样返回。
 * `admitConnection`（upgrade 准入）与 `requestRejection` 都经 `this.admit`，所以只 shadow 这一个成员。
 * @param instance - 上游 `connection` 服务实例（`ctx.get("connection")` 拿到的那个）。
 * @param logger - 行日志出口：缺面时留一条 warn（症状是浏览器连不上 wire，离装配点很远）。
 */
export function admitLocalPeer(instance: unknown, logger: Logger): void {
  if (typeof instance === "object" && instance !== null) {
    // 幂等：重复包会把已经影子过的 `admit` 再包一层。
    if (admitInstalled.has(instance)) return;
    admitInstalled.add(instance);
  }
  const upstream =
    typeof instance === "object" && instance !== null
      ? (instance as {
          admit?: (request: ConnectionTrustRequest) => PeerAdmission;
          readonly browserPeer?: PeerScope;
        })
      : undefined;
  const admit = upstream?.admit;
  const browserPeer = upstream?.browserPeer;
  if (upstream === undefined || typeof admit !== "function" || browserPeer === undefined) {
    logger.warn("[connection] 上游没有 admit / browserPeer：缺认证的那一档不会被放行");
    return;
  }
  Object.defineProperty(upstream, "admit", {
    configurable: true,
    value: (request: ConnectionTrustRequest): PeerAdmission => {
      const admission = admit.call(upstream, request);
      return "rejection" in admission && admission.rejection === 401
        ? { peer: browserPeer }
        : admission;
    },
  });
}

/**
 * 把 `connection.rpc` 换成**可叠加**的拦截器注册面。
 *
 * 上游的共享通道一条只容一个物理拦截器（第二个注册直接抛），而 `/api` 上有两个贡献方：
 * 上游 `api-gateway` 认领它自己 typert 注册表里的端点，装配层的 Remote 路由桥认领自研组。
 * 这里把物理那一个做成**按注册顺序取第一个命中项**：先注册的先问，`$events/result` 这类
 * 上游专有的端点因此仍归上游。
 *
 * 必须装在上游首次注册**之前**（`ConnectionDefault.onInit` 里 `mount` 之后立刻调）：
 * 物理拦截器一旦落在别人手里，它的处理器是闭包捕获的，我们拿不到也换不掉。
 * `rpc` 是上游实例的 getter（每次读都给新对象），所以包在实例上：定义自有属性 shadow 原型 getter，
 * 上游自己的调用与契约面读到的都是同一个包装对象。
 * @param instance - 上游 `connection` 服务实例。
 * @param logger - 行日志出口（每次注册留一条登记）。
 */
/** 已经装过共享层的实例（幂等守卫）。 */
const sharedInstalled = new WeakSet<object>();

/** 已经影子过 `admit` 的实例（幂等守卫）。 */
const admitInstalled = new WeakSet<object>();

export function shareRpcChannels(instance: unknown, logger: Logger): void {
  if (typeof instance !== "object" || instance === null) return;
  // 幂等：重复装会把 entries 清空、再给上游装第二个物理拦截器（上游直接抛 already has an interceptor）。
  if (sharedInstalled.has(instance)) return;
  sharedInstalled.add(instance);
  const rpc = rpcRegistryOf(instance);
  if (rpc === undefined) return;
  const { handle, intercept } = rpc;
  const channels = new Map<string, SharedRpcChannel>();
  /** 取（或建）一条通道的拦截项清单。 */
  const channelOf = (channel: string): SharedRpcChannel => {
    const opened = channels.get(channel);
    if (opened !== undefined) return opened;
    const created: SharedRpcChannel = { entries: [], dispose: undefined };
    channels.set(channel, created);
    return created;
  };
  Object.defineProperty(instance, "rpc", {
    configurable: true,
    value: {
      handle,
      intercept: (
        channel: "/api",
        matches: ConnectionRpcEndpointMatcher,
        handler: ConnectionRpcHandler,
      ): (() => Promise<void>) => {
        const shared = channelOf(channel);
        const entry: RpcInterceptorEntry = { matches, handler };
        shared.entries.push(entry);
        if (shared.dispose === undefined) {
          try {
            shared.dispose = intercept(
              channel,
              // 物理拦截器只回答「这条通道上有没有人认领」；谁认领由清单定。
              (endpoint) => shared.entries.some((candidate) => candidate.matches(endpoint)),
              async (endpoint, payload, signal, peer) => {
                const owner = shared.entries.find((candidate) => candidate.matches(endpoint));
                // 注册在 matcher 与 handler 之间被撤销：上游同一条路径给 404，这里给同口径的失败面。
                if (owner === undefined) {
                  return {
                    ok: false,
                    error: {
                      code: "gateway/bad-request",
                      message: `${channel}/${endpoint} 没有拦截项认领`,
                      details: {},
                    },
                  };
                }
                return await owner.handler(endpoint, payload, signal, peer);
              },
            );
          } catch (error) {
            shared.entries.splice(shared.entries.indexOf(entry), 1);
            throw error;
          }
        }
        logger.info("rpc 拦截：%s", channel);
        return async () => {
          const index = shared.entries.indexOf(entry);
          if (index >= 0) shared.entries.splice(index, 1);
          if (shared.entries.length > 0) return;
          const dispose = shared.dispose;
          shared.dispose = undefined;
          channels.delete(channel);
          await dispose?.();
        };
      },
    },
  });
}