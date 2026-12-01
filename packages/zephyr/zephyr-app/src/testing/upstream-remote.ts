// 起一份**上游**的 `remote`（`@deepseek-ai/dsh-api-gateway/client` 的 `ClientRemoteService`）：B 形态的判据要用真货。
//
// 为什么不用替身：B（dsh 宿主）里提供 `remote` 的就是这一份实现。它与我们的 `Remote` 是否可互换，
// 只能拿真实现验——替身验的是「我们以为它要什么」。
//
// 依赖只补到「能挂载、能调用」：`typert`（`remotes.register`）与 `connection`（`rpc.call`）。流不走，
// 但 `ClientConnectionRpc.open` 要给个非空占位（上游用它判「有本地流载体」）。
import * as UpstreamRemotePlugin from "@deepseek-ai/dsh-api-gateway/client";
import { bootstrapApplication } from "@morlay/zephyr";

/** 一次 wire 调用的记录。 */
export interface WireCall {
  /** `<组>/<方法>`。 */
  readonly endpoint: string;
  /** 发出的载荷（`{ args: … }`）。 */
  readonly payload: unknown;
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
  const reflect = (
    app.ctx as unknown as { reflect: { provide(name: string, value: unknown): void } }
  ).reflect;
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
  // 两份 cordis 副本的声明桥接：上游插件按 vendor 那份 cordis 声明 `ctx`，我们的 `app.ctx` 是 hoisted 那份。
  // 运行时是同一个 cordis，声明不是：同一个文件的相对 specifier 与包名 specifier 会被 TS 当成两个模块，
  // 类型口径见[`how-to-write`](../../../../../.agents/standards/how-to-write.md) 的类型一节。
  // 桥接只在这个测试出口里做一次，写法与 `compat/from-cordis.ts` 的同名桥接一致。
  const mountPlugin = app.ctx.plugin.bind(app.ctx) as unknown as (
    value: unknown,
  ) => Promise<unknown>;
  await mountPlugin(UpstreamRemotePlugin);
  const ctx = app.ctx as unknown as { get(name: string): unknown };
  const remote = ctx.get("remote") as {
    $mount(contribution: unknown): Promise<() => Promise<void>>;
  };
  return {
    ctx,
    calls,
    mount: (contribution) => remote.$mount(contribution),
    dispose: () => app.dispose(),
  };
}
