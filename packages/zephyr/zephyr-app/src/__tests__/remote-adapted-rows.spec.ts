// **上游组成的适配行（`fromCordis(契约, 上游类)`）能不能被入口服务统一注册** —— 三件事实，各有判据。
//
// 入口服务（`RemoteGroupsDefault`）遍历 `ctx[根].reflect.store`，按**类上的** `kRemoteGroupHost` 标记挑宿主，
// 再 `registerRemoteGroup(handlers, instance)`。适配行的实例面是**上游类的实例**（`TerminalController` 之类），
// 不是我们契约的子类。三条判据钉住「这条路对上游组成成立不成立」：
//
// ① 收不收：收不到（装配不抛、表里没有它的端点），而同一份装配里普通宿主行收得到。
// ② 万一收进来，wire 形状对不对：不对。上游 terminal 的 descriptor 里第一个参数是
//    `{ name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent' }` + `scope: { context: 'agent', wire: 'agentId' }`
//    （`vendor/deepseek-harness/packages/api/terminal-controller/lib/typert.remote-client.ts:236-274`）：
//    wire 上是**字符串**，把它换成 `Agent` 的是**上游 gateway 的 lookup 解析**。我们的 `registerRemoteGroup`
//    没有 lookup 那一步（`register.ts` 的 `argsOf` 只按名字取 `args[name]`），所以它转交给上游的会是字符串。
// ③ 与上游自己那套（`typertRemote` 标记 → gateway 的 SRC 认领）会不会打架：不打架，因为两边根本不同源；
//    而**一旦**两边都有（把上游实例硬塞进表），表的优先级会让上游那一份永远轮不到（`MuxServer.open` 先查表）。
//
// 结论见 `.agents/designs/20261206-remote组的一个声明面与一个消费入口.md` 的「结论 2」。
import { bootstrapApplication, configure, Injectable, type Context, type ProviderEntry } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import {
  ClientConnectionDefault,
  provideClientConnection,
  provideClientRemote,
} from "@morlay/zephyr-app/client";
import { provideRemoteGroups } from "../api-remotes/provide.ts";
import { ApiGatewayDefault } from "../api-gateway/api-gateway.service.ts";
import { Connection } from "../connection/contract.ts";
import { RemoteHandlers } from "../api-gateway/remote-handlers.contract.ts";
import { RemoteHandlersDefault } from "../api-gateway/remote-handlers.service.ts";
import { provideTypert } from "../typert/provide.ts";
import { connectionStandIn } from "./support/stand-ins.ts";
import { isObjectLike, propertyOf } from "../client/shape.ts";
import { isRemoteGroupHost, registerRemoteGroup, RemoteGroup, RemoteMethod } from "../remote/index.ts";

// -------------------------------------------------------------------------------------------------
// 一对「上游形态」的替身：契约与上游类**不相干**，与真实那一对（`TerminalEndpoint` / `TerminalController`）同形。
// -------------------------------------------------------------------------------------------------

/** 上游实例收到的实参（每次调用一条）。 */
const UPSTREAM_CALLS: unknown[][] = [];

/**
 * 「上游类」：签名按上游真实口径写（`close(agent: Agent, id: WebTerminalId)`）。
 *
 * 读 `agent.ctx.id` 是上游的真实读法（`TerminalController.close` 走 `ownerOf(agent)`）：
 * 拿到字符串时它不是对象，直接抛——这正是这一档 wire 形状不成立的症状。
 */
class FakeUpstreamController {
  /**
   * 关掉一个终端。
   * @param agent - 上游的 `Agent` 面。
   * @param id - 终端 id。
   * @returns 一行结果。
   * @throws 第一个实参不是 `Agent` 面。
   */
  async close(agent: unknown, id: unknown): Promise<unknown> {
    UPSTREAM_CALLS.push([agent, id]);
    const owner = propertyOf(agent, "ctx");
    if (!isObjectLike(owner)) {
      throw new TypeError("Terminal attachment requires an Agent");
    }
    return { agentId: propertyOf(agent, "id"), id };
  }
}

/** 上游实例（`apply` 与判据共用一份，好让判据读它的标记）。 */
const UPSTREAM_INSTANCE = new FakeUpstreamController();

/**
 * 「上游插件」（对象形态）：发布实例 + 挂上游自己那套 SRC 标记。
 *
 * 真实那一份是 cordis `Service` 子类、继承上游 `TypertRemoteService`（构造里给自己写 `typertRemote`）。
 * 这里照 `register.ts` 的 `markUpstreamSrc` 同一口径手写两处标记——本判据要看的是**上游那条路**，
 * 不是我们的 `registerRemoteGroup` 会不会替它挂。
 */
const FAKE_UPSTREAM_PLUGIN = {
  name: "fake-upstream-controller",
  apply(ctx: { provide(name: string, value: unknown): unknown }): void {
    Object.defineProperty(UPSTREAM_INSTANCE, "typertRemote", {
      value: Object.freeze({
        service: UPSTREAM_INSTANCE,
        serviceKey: "terminalController",
        namespace: "probeAdapted",
      }),
      configurable: true,
    });
    Object.defineProperty(Object.getPrototypeOf(UPSTREAM_INSTANCE), "@deepseek-ai/dsh-typert-protocol/remote-methods", {
      value: Object.freeze({
        version: 1,
        methods: Object.freeze([{ method: "close", invocation: { kind: "direct" } }]),
      }),
      configurable: true,
    });
    ctx.provide("terminalController", UPSTREAM_INSTANCE);
  },
};

/** 契约（两端共用面）：组名与 wire 参数名只在这里声明。 */
@RemoteGroup({ name: "probeAdapted" })
class ProbeAdaptedEndpoint {
  /**
   * 关掉一个终端。
   * @param agentId - wire 上的会话 id（**字符串**，不是 `Agent`）。
   * @param id - 终端 id。
   * @returns 无值结果。
   */
  @RemoteMethod({ parameters: ["agentId", "id"] })
  async close(agentId: string, id: string): Promise<unknown> {
    throw new Error(`契约类未实现：${agentId}/${id}`);
  }
}

/** 适配行：`fromCordis(契约, 上游类)` + descriptor 声明（agent 侧那 5 条行的形态）。 */
@RemoteGroup({ loadTypertRemote: async () => ({ descriptors: [] }) })
@Injectable()
class ProbeAdaptedHost extends fromCordis(ProbeAdaptedEndpoint, FAKE_UPSTREAM_PLUGIN) {
  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx);
  }
}

/** 正向对照：**普通宿主行**（`extends` 契约、自己实现方法）——入口服务应当收它。 */
@RemoteGroup({ name: "probePlain" })
class ProbePlainContract {
  /**
   * 一个无参方法。
   * @returns 固定回话。
   */
  @RemoteMethod()
  async ping(): Promise<string> {
    throw new Error("契约类未实现");
  }
}

@RemoteGroup()
class ProbePlainHost extends ProbePlainContract {
  override async ping(): Promise<string> {
    return "pong";
  }
}

/** 客户端半（`Remote` 与它的传输）：`$mount` 那一面要它。 */
const CLIENT_HALF = [
  ...provideClientConnection(configure(ClientConnectionDefault, { origin: "http://127.0.0.1:1" })),
  ...provideClientRemote(),
];

/**
 * 「如果照普通宿主行那样，把上游实例当实现转发」：契约的两个 wire 参数原样交给上游。
 *
 * 它不是真代码，是 ② 的对照组——用来量出「wire 上是字符串」与「上游要 Agent 面」之间那道缝。
 */
@RemoteGroup()
class ProbeShapeHost extends ProbeAdaptedEndpoint {
  override async close(agentId: string, id: string): Promise<unknown> {
    return await UPSTREAM_INSTANCE.close(agentId, id);
  }
}

/** `boot` 的选项。 */
interface BootOptions {
  /** 装适配行（它与 `ProbeShapeHost` 是同一个契约的两个子类，不能在同一份装配里）。 */
  readonly adapted?: boolean;
  /** 额外条目。 */
  readonly extra?: readonly ProviderEntry[];
}

/**
 * 起一份「宿主执行面 + 客户端 API 面 + 装载入口 + 一个 `probeAdapted` 的宿主行」的装配。
 * @param options - 装哪个 `probeAdapted` 宿主行，以及额外条目。
 * @returns 装配结果。
 */
async function boot(options: BootOptions = {}) {
  const app = await bootstrapApplication({
    providers: [
      ...CLIENT_HALF,
      RemoteHandlersDefault,
      options.adapted === false ? ProbeShapeHost : ProbeAdaptedHost,
      ProbePlainHost,
      ...provideRemoteGroups(),
      ...(options.extra ?? []),
    ],
    timeoutMs: 15_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

/**
 * `store` 里的登记项。
 * @param app - 装配结果。
 * @returns `[服务名, 值]`（按登记顺序）。
 */
function storeRowsOf(app: { readonly ctx: object }): Array<[string, unknown]> {
  const root: unknown = Reflect.get(app.ctx, Symbol.for("cordis.root")) ?? app.ctx;
  const store = propertyOf(propertyOf(root, "reflect"), "store");
  if (!isObjectLike(store)) return [];
  return Reflect.ownKeys(store).map((key): [string, unknown] => [
    String(propertyOf(Reflect.get(store, key), "name")),
    propertyOf(Reflect.get(store, key), "value"),
  ]);
}

describe("上游组成的适配行与入口服务", { timeout: 20_000 }, () => {
  test("① 收不到：适配行不进执行面，普通宿主行照常进（同一份装配的对照）", async () => {
    const app = await boot();
    const handlers = app.get(RemoteHandlers);
    // 正向对照先立：入口服务确实在工作——普通宿主行的端点进了表。
    await expect(handlers.invoke("probePlain/ping", {})).resolves.toBe("pong");
    // 适配行：不在表里，调用是「没有实现」，上游一次都没被调。
    expect(handlers.has("probeAdapted/close"), "适配行的端点不该进我们的表").toBe(false);
    await expect(handlers.invoke("probeAdapted/close", { agentId: "a1", id: "t1" })).rejects.toThrow(
      "没有实现",
    );
    expect(UPSTREAM_CALLS, "上游一次都不该被调到").toEqual([]);
    // 机制两层，都是装配器既有语义、不是这一行的选择：
    // 1. **适配行实例自己不进 store**：`bootstrap.ts` 第一阶段对适配行（`kAdapted`）跳过 reflect.provide
    //    （它的契约面要等 mount 之后才有）。所以入口服务连"看到它"的机会都没有。
    // 2. store 里属于这一组的是**上游实例**（上游自己的服务名），它的构造面没有我们的宿主标记。
    const rows = storeRowsOf(app);
    expect(
      rows.filter(([, value]) => propertyOf(value, "constructor") === ProbeAdaptedHost),
      "适配行实例不进 store：没有可被入口服务收集的登记项",
    ).toEqual([]);
    const upstream = rows.find(([name]) => name === "terminalController");
    expect(upstream, "上游按自己的名字发布了实例").toBeDefined();
    const upstreamCtor = propertyOf(upstream?.[1], "constructor");
    expect(isRemoteGroupHost(upstreamCtor), "上游实例的构造面不带宿主标记").toBe(false);
    // 反过来：把上游实例硬塞给 `registerRemoteGroup` 也不会成立——它连组名都取不到。
    expect(() => registerRemoteGroup(handlers, UPSTREAM_INSTANCE)).toThrow(
      "没有 @RemoteGroup",
    );
  });

  test("② 硬当宿主用，wire 形状不对：上游要 `Agent` 面，wire 上只有字符串 `agentId`", async () => {
    // 这一条模拟「如果我们照普通宿主行那样，把上游实例当实现转发」：契约方法收 wire 的两个命名参数，
    // 原样交给上游。上游的 `close(agent, id)` 读 `agent.ctx` ⇒ 拿到字符串必然拒绝。
    UPSTREAM_CALLS.length = 0;
    const app = await boot({ adapted: false });
    const handlers = app.get(RemoteHandlers);
    await expect(handlers.invoke("probeAdapted/close", { agentId: "a1", id: "t1" })).rejects.toThrow(
      "Terminal attachment requires an Agent",
    );
    expect(UPSTREAM_CALLS, "上游收到的是 wire 原文（字符串）").toEqual([["a1", "t1"]]);
  });

  test("③ 不打架：两侧不同源，各自的执行面各自认领", async () => {
    /** `/api` 上登记过的认领项（按注册顺序，与 `shareRpcChannels` 的 entries 同序）。 */
    const entries: Array<{ matches: (endpoint: string) => boolean }> = [];
    const connection = connectionStandIn({
      intercept: (_channel: string, matches: (endpoint: string) => boolean) => {
        entries.push({ matches });
        return async (): Promise<void> => {};
      },
    });
    const app = await boot({
      extra: [...provideTypert(), ApiGatewayDefault, { provide: Connection, useValue: connection }],
    });
    const handlers = app.get(RemoteHandlers);
    // 我们的表里没有适配行的端点：入口服务收不到它，也就没替它注册。
    expect(handlers.has("probeAdapted/close")).toBe(false);
    // 两个认领项：第 0 个是我们表的桥（`RemoteHandlersDefault.onInit` 挂的），第 1 个是上游 gateway
    // 自己的 SRC 扫描（`collectSrcClaims` 读实例上的 `typertRemote`）。
    expect(entries.length, "两条认领项都要在，否则下面的对照是空话").toBe(2);
    const ours = entries[0]?.matches;
    const upstream = entries[1]?.matches;
    if (ours === undefined || upstream === undefined) throw new Error("认领项没拿到");

    // 适配行的端点：**只有**上游认领——我们的表里没有它。
    expect(upstream("probeAdapted/close"), "上游认领它自己的端点").toBe(true);
    expect(ours("probeAdapted/close"), "我们的表不认领它（入口服务收不到适配行）").toBe(false);

    // 普通宿主行：**两边都认领**——`registerRemoteGroup` 会替它挂上游 SRC 标记（`markUpstreamSrc`：
    // 让 dsh 形态的上游 gateway 也认得出我们的组）。同一条 `/api` 上两个认领项不冲突：
    // `shareRpcChannels` 按注册顺序取第一个命中项，我们的桥排在前面——我们执行，上游只多认领。
    expect(ours("probePlain/ping"), "我们的桥认领它").toBe(true);
    expect(upstream("probePlain/ping"), "上游也被打了标记（多认领，不执行）").toBe(true);

    // 流式那一侧：我们的表里查不到适配行的流（执行面根本没进表）。上游的流式判定读它自己的注册表
    // （`typert.remotes`），与我们的表不同源，互不影响。
    expect(
      handlers.stream("probeAdapted/close", {}, new AbortController().signal),
      "适配行不进执行面：我们的表里没有它的流",
    ).toBeUndefined();
  });
});
