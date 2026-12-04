// 起一份**上游**的 `remote`（`@deepseek-ai/dsh-api-gateway/client` 的 `ClientRemoteService`）：B 形态的判据要用真货。
//
// 为什么不用替身：B（dsh 宿主）里提供 `remote` 的就是这一份实现。它与我们的 `Remote` 是否可互换，
// 只能拿真实现验——替身验的是「我们以为它要什么」。
//
// 依赖只补到「能挂载、能调用」：`typert`（`remotes.register`）与 `connection`（`rpc.call`）。流不走，
// 但 `ClientConnectionRpc.open` 要给个非空占位（上游用它判「有本地流载体」）。
import * as UpstreamRemotePlugin from "@deepseek-ai/dsh-api-gateway/client";
import { bootstrapApplication } from "@morlay/zephyr";
import { isObjectLike, propertyOf } from "../client/shape.ts";

/** 一次 wire 调用的记录。 */
export interface WireCall {
  /** `<组>/<方法>`。 */
  readonly endpoint: string;
  /** 发出的载荷（`{ args: … }`）。 */
  readonly payload: unknown;
}

/**
 * 把一个上游插件挂到装配上。
 *
 * 上游插件的 `apply(ctx)` 声明在**它自己那份 cordis** 上，与本包的 `Context` 是两个模块身份；
 * 运行期是同一个 cordis。所以这里经反射调 `ctx.plugin`（本包 `Context` 上它就是 `unknown` 入口，
 * `injection.ts:123`）：装载语义不变，也不需要把上游模块断言成那份 `Plugin`。
 * @param host - 装配根 ctx（只用到它的 `plugin` 方法）。
 * @param module - 上游插件模块（`apply(ctx)`）。
 * @throws ctx 上没有 `plugin`（不是 cordis 的 ctx）。
 */
async function mountPluginOf(host: object, module: object): Promise<void> {
  const plugin = propertyOf(host, "plugin");
  if (typeof plugin !== "function") throw new TypeError("[spec] 装配 ctx 上没有 plugin");
  await Reflect.apply(plugin, host, [module]);
}

/**
 * 取上游 `remote` 的装载面（`ctx.get("remote")` 给的是 `unknown`）。
 * @param value - 按名字读到的服务实例。
 * @returns 装载面。
 * @throws 上游没把 `remote` 挂上（或挂的不是这一面）。
 */
function upstreamRemoteOf(value: unknown): {
  $mount(contribution: unknown): Promise<() => Promise<void>>;
} {
  if (!isObjectLike(value) || typeof Reflect.get(value, "$mount") !== "function")
    throw new TypeError("[spec] 上游没有挂出 remote.$mount");
  return { $mount: (contribution) => Reflect.apply(Reflect.get(value, "$mount"), value, [contribution]) };
}

/** 起好的上游 `remote`。 */
export interface UpstreamRemoteHost {
  /** 装配根 ctx（上游的行与 `remote.<组>` 都在它上面）。 */
  readonly ctx: { get(name: string): unknown };
  /** 抓到的 wire 调用。 */
  readonly calls: WireCall[];
  /** 上游 `remote` 的装载面。 */
  readonly mount: (contribution: unknown) => Promise<() => Promise<void>>;
  /** 卸载。 */
  dispose(): Promise<void>;
}

/**
 * 起一份上游 `remote`（真实现，依赖用最小替身）。
 * @param reply - `rpc.call` 的应答值（默认给一个空对象）。
 * @returns 起好的宿主。
 */
export async function mountUpstreamRemote(reply: unknown = {}): Promise<UpstreamRemoteHost> {
  // 空清单只为拿一个 cordis 根 ctx：上游插件挂上去，它要的两个服务用 `reflect.provide` 补。
  const app = await bootstrapApplication({ providers: [] });
  const calls: WireCall[] = [];
  // 本包的 `Context` 就声明了 `reflect`（`injection.ts:57`）：直接用，不再断言一次。
  const reflect = app.ctx.reflect;
  reflect.provide("typert", {
    remotes: { register: () => async () => undefined },
    contexts: { getClient: () => undefined },
  });
  reflect.provide("connection", {
    interactions: "none",
    generation: 0,
    rpc: {
      // 非 `undefined` 时上游不会去起 mux 流（本判据不需要流）。
      open: () => undefined,
      call: async (_path: string, endpoint: string, payload: unknown) => {
        calls.push({ endpoint, payload });
        return { ok: true, value: reply };
      },
    },
    openWebSocket: () => {
      throw new Error("本判据不用流");
    },
    start: () => ({ stop: () => undefined }),
  });
  // 上游插件按**它自己那份 cordis**声明 `apply(ctx)`（vendor 的那份声明），与本包的 `Context` 是两个
  // 模块身份；运行期是同一个 cordis。所以这里包一层：`apply` 经反射取出来、以本包 ctx 调它，
  // 装载语义（`apply` 跑一次、dispose 归 fiber）完全不变，只是不用把 ctx 断言成那份 vendor 声明。
  await mountPluginOf(app.ctx, UpstreamRemotePlugin);
  const ctx = app.ctx;
  const remote = upstreamRemoteOf(ctx.get("remote"));
  return {
    ctx,
    calls,
    mount: (contribution) => remote.$mount(contribution),
    dispose: () => app.dispose(),
  };
}