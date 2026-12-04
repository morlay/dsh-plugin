// 判据：`sessionMode` 组的**声明**只有一处（契约上的 `@RemoteGroup({ loadTypertRemote })`），**装载**只有一处
// （zephyr-app 的入口服务 `RemoteGroupsDefault`）。端点实现行自己不再注册（没有 `onInit` + `registerRemoteGroup`）。
//
// 两条一起才有牙：装 `provideRemoteGroups()` 时 `sessionMode/*` 可调；不装时同一个端点**没人认领**
// （`handlers.invoke` 抛）。只判前者的话，「谁顺手注册过一次」也能绿。
//
// descriptor 的写法也钉住：它写在**契约**上（两端共用面，宿主与客户端读同一份）。写成 `async () =>` 的函数
// 形态是为了避开 TDZ——装饰器实参在类初始化前求值，箭头函数体要到 `loadTypertRemote()` 调用时才执行。
import { bootstrapApplication, type App } from "@morlay/zephyr";
import { RemoteHandlers, RemoteHandlersDefault, provideRemoteGroups } from "@morlay/zephyr-app";
import { remoteGroupOptionsOf, remoteMethodsOf } from "@morlay/zephyr-app/remote";
import { onTestFinished } from "vitest";
import { describe, expect, test } from "@morlay/session-mode/testing";
import { isRecord } from "../record.ts";
import { provideSessionModeEndpoints } from "../session-mode.provide.ts";
import { SessionModeEndpoint } from "../endpoint/session-mode.endpoint.ts";
import { sessionModeTestProviders } from "./support/session-mode-providers.ts";

/**
 * 一条 descriptor 的 `id`（`<组>/<方法>`）；读不到形状时给一句可读的说明，不混成 `undefined`。
 * @param entry - `descriptor.descriptors` 的一项（框架不解释内容，元素是 `unknown`）。
 * @returns `id` 字段，或说明它不是对象。
 */
function descriptorIdOf(entry: unknown): unknown {
  return isRecord(entry) ? entry["id"] : "(不是对象)";
}

/**
 * 起一份装配：本包 headless 夹具 + wire 那一行，`groups` 决定装不装 remote 组的装载入口。
 *
 * 端点实现行（`provideSessionModeEndpoints()`）**不含**注册：它的 `@RemoteGroup` 就是声明，
 * 注册由 `provideRemoteGroups()` 这一行做。
 * @param groups - 装不装 `provideRemoteGroups()`。
 * @returns 装配好的应用。
 */
async function boot(groups: boolean): Promise<App> {
  const app = await bootstrapApplication({
    providers: [
      ...sessionModeTestProviders(),
      // 宿主半的执行面：`<组>/<方法>` 可调（没有 wire 载体时会打一条警告，不影响路由表）。
      RemoteHandlersDefault,
      ...provideSessionModeEndpoints(),
      ...(groups ? provideRemoteGroups() : []),
    ],
    timeoutMs: 30_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

describe("sessionMode 组：一个声明面、一个装载入口", () => {
  test("装装载入口之后 `sessionMode/*` 仍可调（端点行不再自己注册）", async () => {
    const app = await boot(true);
    const handlers = app.get(RemoteHandlers);
    expect(handlers.has("sessionMode/roster"), "装载入口必须认领这一组").toBe(true);
    // 裸值协议：实现返回什么就是什么（这里就是 `SessionModeDefault.roster()` 那份清单）。
    expect(await handlers.invoke("sessionMode/roster", {})).toMatchObject({ default: "coding" });
  });

  test("不装装载入口：同一个端点没人认领（注册来自那一行，不是端点行自己）", async () => {
    const app = await boot(false);
    const handlers = app.get(RemoteHandlers);
    expect(handlers.has("sessionMode/roster")).toBe(false);
    await expect(handlers.invoke("sessionMode/roster", {})).rejects.toThrow(/没有实现/u);
  });

  test("契约的惰性绑定覆盖它声明的全部方法（运行期：真调 remoteDescriptorsOf 比对 id 集合）", async () => {
    // **只判运行行为**：读一次惰性绑定、把它编出来的 descriptor id 与契约方法集逐条比。
    // 「绑定必须写在契约上、不在实现类上」是**源码结构**判据，已搬到 `just audit` 的
    // 「绑定只在 src/endpoint/ 的契约上声明」（那条扫全仓、用 AST，比这里读一个类更彻底）。
    const load = lazyBindingOf(SessionModeEndpoint);
    if (load === undefined) throw new Error("契约必须给出惰性绑定");
    const binding: unknown = await load();
    const descriptors: unknown = isRecord(binding) ? binding["descriptors"] : undefined;
    expect(
      (Array.isArray(descriptors) ? descriptors : []).map((entry) => descriptorIdOf(entry)),
    ).toEqual(remoteMethodsOf(SessionModeEndpoint).map((method) => `sessionMode/${method}`));
  });
});
/**
 * 一个类上 @RemoteGroup 的**惰性绑定**（`remoteGroupOptionsOf` 已沿原型链取）。
 *
 * 字段名只有 {@link RemoteGroupOptions.loadTypertRemote} 一个：改名前后都认会让判据在过渡期静默失效。
 * @param cls - 契约类或实现类。
 * @returns 惰性通道；没声明就是 `undefined`。
 */
function lazyBindingOf(cls: unknown): (() => Promise<unknown>) | undefined {
  return remoteGroupOptionsOf(cls)?.loadTypertRemote;
}
