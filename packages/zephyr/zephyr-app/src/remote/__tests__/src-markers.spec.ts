// 判据：**上游 gateway 认得自研组**（dsh 形态里唯一会认领我们端点的路径）。
//
// dsh 形态没有我们的 `Connection`（派生名 `zephyr-connection`），所以表的拦截器挂不上；那儿能认领的只有
// 上游 gateway 的 SRC 标记。两个标记由 `registerRemoteGroup` 挂上，这里用**上游自己的读口**
// （`remoteMethods()`）与**上游自己的 gateway**（`invoke`：它与认领走同一份 props + 同一份标记）来验。
import type { InvokeRemoteRequest } from "../../typert/gateway.contract.ts";
// 走源码子路径而不是包根：这个 program 里包根的 `.` 解析不到 `remoteMethods`（类型面上的面不完整），
// 而子路径是上游自己 `exports` 出来的（`./src/*`），本仓多处上游引用也是这个口径。
import { remoteMethods } from "@deepseek-ai/dsh-typert-protocol/src/index.ts";
import { bootstrapApplication, inject, Injectable, tokenMetaOf, type App } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { ApiGatewayDefault } from "../../api-gateway/api-gateway.service.ts";
import { Connection } from "../../connection/contract.ts";
import { RemoteHandlers } from "../../api-gateway/remote-handlers.contract.ts";
import { RemoteHandlersDefault } from "../../api-gateway/remote-handlers.service.ts";
import { provideTypert } from "../../typert/provide.ts";
import { TypertGateway } from "../../typert/gateway.contract.ts";
import { Remote, RemoteGroup } from "../decorators.ts";
import { registerRemoteGroup } from "../register.ts";
import { connectionStandIn, peerIdOf } from "../../__tests__/support/stand-ins.ts";
import { propertyOf } from "../../client/shape.ts";

/** 标了 `@Remote` 的一组：一个 unary + 一个流式（标记里要能区分）。 */
@RemoteGroup({ name: "probe" })
class ProbeEndpoint {
  @Remote()
  async rows(request: { readonly q?: string }): Promise<unknown> {
    return { rows: [{ id: "s1" }], q: request?.q };
  }

  @Remote({ mode: "stream" })
  async *follow(request: { readonly q?: string }): AsyncGenerator {
    yield request?.q;
  }
}

/** 同一形状但**不注册**的组：反向判据用（没有标记 ⇒ 上游不该认领）。 */
@RemoteGroup({ name: "probeUnmarked" })
class UnmarkedEndpoint {
  @Remote()
  async rows(request: { readonly q?: string }): Promise<unknown> {
    return { q: request?.q };
  }
}

/** 标了的那一份：`onInit` 里走 `registerRemoteGroup`（真端点就是这么注册的）。 */
@Injectable()
class ProbeEndpointDefault extends ProbeEndpoint {
  private readonly handlers = inject(RemoteHandlers);

  onInit(): void {
    registerRemoteGroup(this.handlers, this);
  }
}

/** 没注册的那一份：服务照旧发布，但没有标记。 */
@Injectable()
class UnmarkedEndpointDefault extends UnmarkedEndpoint {}

/**
 * 起一份「typert + 上游 gateway（我们的适配行）+ 两个端点」的装配。
 *
 * 表也在（真端点都注册进它）：这份装配里**没有 `Connection`**，所以表不会去挂 `/api` 拦截器——
 * 认领只剩上游 gateway 的 SRC 那条路，正是 dsh 形态的形状。
 * @returns 装配结果。
 */
async function boot(): Promise<App> {
  const app = await bootstrapApplication({
    providers: [
      ...provideTypert(),
      RemoteHandlersDefault,
      ApiGatewayDefault,
      ProbeEndpointDefault,
      UnmarkedEndpointDefault,
    ],
    timeoutMs: 15_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

/**
 * 一条 invoke 请求（peer 用最小形状：本判据不碰准入）。
 * @param endpoint - `<组>/<方法>`。
 * @param args - 命名参数。
 * @returns 上游 `invoke` 的入参。
 */
function invokeRequest(
  app: App,
  method: string,
  args: Record<string, unknown>,
  namespace = "probe",
): InvokeRemoteRequest {
  return {
    namespace,
    method,
    args,
    peer: {
      // 只有 `id` 是品牌类型（`dsh-brand`）：品牌在运行期就是字符串，转换收在 `peerIdOf` 一处。
      id: peerIdOf("spec-peer"),
      ctx: app.ctx,
      principal: { kind: "owner" },
      interactions: "answer",
      signal: new AbortController().signal,
      dispose: async (): Promise<void> => {},
    },
  };
}

/**
 * 起一份**带 `Connection` 替身**的装配，把上游 gateway 的认领 matcher 抓出来。
 *
 * 认领 matcher 是上游在 `ctx.inject(['connection'], …)` 回调里注册的（`index.ts:255-261`）：
 * 把 `Connection` 令牌给一个只记录 `intercept` 的替身，回调当场执行，matcher 就拿到了。
 * @returns 应用与 matcher。
 */
async function bootWithClaim(): Promise<{
  app: App;
  matches: (endpoint: string) => boolean;
}> {
  const captured: ((endpoint: string) => boolean)[] = [];
  const connection = connectionStandIn({
    intercept: (_channel: string, matches: (endpoint: string) => boolean) => {
      captured.push(matches);
      return async (): Promise<void> => {};
    },
  });
  const app = await bootstrapApplication({
    providers: [
      ...provideTypert(),
      RemoteHandlersDefault,
      ApiGatewayDefault,
      ProbeEndpointDefault,
      UnmarkedEndpointDefault,
      { provide: Connection, useValue: connection },
    ],
    timeoutMs: 15_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  // 上游 gateway 注册的那一条在表那条之后（清单顺序）：取**最后**一条，那才是上游的认领判据。
  const matches = captured[captured.length - 1];
  if (matches === undefined) throw new Error("上游 gateway 没有注册 `/api` 的认领 matcher");
  return { app, matches };
}

describe("上游 gateway 认得自研组（SRC 标记）", () => {
  test("认领：上游自己的 `claimsEndpoint` 认 `probe/*`，不认没标记的组与不存在的端点", async () => {
    const { matches } = await bootWithClaim();
    expect(matches("probe/rows"), "标了 @Remote 的组必须被上游认领").toBe(true);
    expect(matches("probe/follow"), "流式方法同样属于这一组").toBe(true);
    expect(matches("probeUnmarked/rows"), "没注册的组不该被认领（反向判据）").toBe(false);
    expect(matches("nobody/serves")).toBe(false);
  });

  test("上游的读口 `remoteMethods()` 读得到我们挂的标记；没注册的组一条也没有", async () => {
    const app = await boot();
    expect(remoteMethods(app.get(ProbeEndpointDefault))).toEqual([
      { method: "rows", invocation: { kind: "direct" } },
      { method: "follow", mode: "stream", invocation: { kind: "direct" } },
    ]);
    expect(
      remoteMethods(app.get(UnmarkedEndpointDefault)),
      "没有标记的组：上游读口给空（反向判据的底）",
    ).toEqual([]);
  });

  test("`typertRemote` 的三个字段与上游 `readBinding` 的口径一致", async () => {
    const app = await boot();
    const instance = app.get(ProbeEndpointDefault);
    // 标记是 `registerRemoteGroup` 用 `defineProperty` 挂上去的：按名字读，逐格看。
    const marker = propertyOf(instance, "typertRemote");
    expect(propertyOf(marker, "service"), "`service` 必须是实例本身").toBe(instance);
    expect(propertyOf(marker, "serviceKey"), "`serviceKey` 必须是 cordis 服务名").toBe(
      tokenMetaOf(ProbeEndpointDefault).name,
    );
    expect(propertyOf(marker, "namespace")).toBe("probe");
  });

  test("真调用：上游 `invoke` 从标记推断参数并直接调到实现方法（不走我们的表）", async () => {
    const app = await boot();
    const gateway = app.get(TypertGateway);
    await expect(
      gateway.invoke(invokeRequest(app, "rows", { request: { q: "hello" } })),
    ).resolves.toEqual({ rows: [{ id: "s1" }], q: "hello" });
  });

  test("反向：没有标记的组，上游解析不到（`gateway/invocation-unavailable`）", async () => {
    const app = await boot();
    const gateway = app.get(TypertGateway);
    await expect(
      gateway.invoke(invokeRequest(app, "rows", { request: { q: "x" } }, "probeUnmarked")),
    ).rejects.toMatchObject({ code: "gateway/invocation-unavailable" });
  });
});