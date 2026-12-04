// **阶段 0 的闭环判据**：一个只存在于本文件的假组，装进 `bootstrapApplication` 之后
// `handlers.invoke('<组>/<方法>')` 通、`remote.<组>` 可读，全程不写任何 `remoteDescriptor(...)`。
//
// 咬住的是「同一个组要声明两遍」这个病：组名、方法名与 descriptor 全在 `@RemoteGroup` 的一个参数对象上，
// 装载入口（`RemoteGroupsDefault`）一处读完；装配面不再有第二处手抄，也不需要有人记得在 `onInit` 里注册。
//
// 三个假组各守一件事：`probe` 是闭环本体（descriptor 在**契约**上，实现类继承）；
// `probeBoth` 守「TypertRemote 与 loadTypertRemote 都给时以 TypertRemote 为准」；`probeLazy` 守惰性通道，
// 用的正是自研组的产物（`remoteDescriptorsOf`）。
import { bootstrapApplication, configure, type App } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import {
  ClientConnectionDefault,
  provideClientConnection,
  provideClientRemote,
} from "@morlay/zephyr-app/client";
import { provideRemoteGroups } from "../api-remotes/provide.ts";
import { RemoteHandlers } from "../api-gateway/remote-handlers.contract.ts";
import { RemoteHandlersDefault } from "../api-gateway/remote-handlers.service.ts";
import { callableOf, propertyOf, recordOf } from "../client/shape.ts";
import { Remote, RemoteGroup, RemoteMethod, remoteDescriptorsOf } from "../remote/index.ts";

/**
 * 取一个动态面上的成员并当方法用（`remote.<组>` 的运行期成员没有静态类型）。
 * @param face - 那个面。
 * @param name - 成员名。
 * @returns 调用口。
 * @throws 面上没有这个名字的函数。
 */
function methodOf(face: unknown, name: string): (...args: readonly unknown[]) => unknown {
  const method = callableOf(face, name);
  if (method === undefined) throw new Error(`[spec] 面上没有 ${name}`);
  return method;
}

/**
 * 一份**上游形态**的 descriptor（`$mount` 只读 `namespace` / `method`，其余字段框架不解释）。
 *
 * 手写而不是取产物：本判据要证的是「声明面一行、消费面一处」，不是某个上游包的 wire 面。
 */
const PROBE_REMOTE = {
  package: "@spec/probe",
  descriptors: [
    {
      id: "probe#probe/rows",
      service: "probe",
      namespace: "probe",
      method: "rows",
      invocation: { kind: "direct" as const },
      parameters: [],
      result: { mode: "strict" as const },
    },
  ],
};

/** 两条通道都给时的两份**不同**绑定：哪一份生效，看 `remote.<组>` 上有哪个方法。 */
const BOTH_REMOTE = { descriptors: [{ namespace: "probeBoth", method: "stat" }] };
const BOTH_LAZY_REMOTE = { descriptors: [{ namespace: "probeBoth", method: "lazy" }] };

/** `probeBoth` 的惰性通道被走过几次（`descriptor` 优先时必须一直是 0）。 */
let lazyLoads = 0;

/** `probeLazy` 的惰性通道被走过几次（只有它时必须是 1：证明那条通道真的被用上）。 */
let lazyOnlyLoads = 0;

/**
 * 闭环本体：**契约**上写组名与 descriptor，方法体抛「未实现」（宿主实现类在下面覆盖）。
 */
@RemoteGroup({ name: "probe", TypertRemote: PROBE_REMOTE })
class ProbeEndpoint {
  /**
   * 一个带请求的 unary 方法。
   * @param request - 请求（wire 上叫 `request`，与宿主 `requestOf` 的剥层约定对称）。
   * @returns 一行结果。
   */
  @RemoteMethod()
  async rows(request: { readonly q?: string }): Promise<{ readonly rows: readonly string[] }> {
    throw new Error(`契约类未实现：${request.q ?? ""}`);
  }
}

/** 宿主实现行：`@RemoteGroup()` 不写名字也不写 descriptor——两个都从契约继承。 */
@RemoteGroup()
class ProbeEndpointDefault extends ProbeEndpoint {
  override async rows(request: { readonly q?: string }): Promise<{ readonly rows: readonly string[] }> {
    return { rows: [`${request.q ?? ""}:ok`] };
  }
}

/** 两个通道都给：`TypertRemote` 必须先赢，`loadTypertRemote` 一次都不该被调。 */
@RemoteGroup({ name: "probeBoth", TypertRemote: BOTH_REMOTE, loadTypertRemote: async () => {
  lazyLoads += 1;
  return BOTH_LAZY_REMOTE;
} })
class ProbeBothEndpoint {
  /**
   * 只是让契约有一个方法（本组的判据在 `remote.probeBoth` 那一面，不看调用）。
   * @returns 空对象。
   */
  @RemoteMethod()
  async stat(): Promise<Record<string, never>> {
    throw new Error("契约类未实现");
  }
}

/** 上面那份的宿主行（本判据只要它的实例面存在）。 */
@RemoteGroup()
class ProbeBothEndpointDefault extends ProbeBothEndpoint {
  override async stat(): Promise<Record<string, never>> {
    return {};
  }
}

/** 只有惰性通道的一组：descriptor 由 `remoteDescriptorsOf(自身契约)` 现算（自研组的真实用法）。 */
@RemoteGroup({ name: "probeLazy" })
class ProbeLazyEndpoint {
  /**
   * 无参方法（`remoteDescriptorsOf` 会把它编成零个 wire 参数的一条）。
   * @returns 固定回话。
   */
  @RemoteMethod()
  async ping(): Promise<string> {
    throw new Error("契约类未实现");
  }
}

/**
 * 惰性通道写在**实现类**上：`remoteDescriptorsOf(ProbeLazyEndpoint)` 在这里求值时契约已经声明完
 * （写在契约自己的装饰器实参里是 TDZ：那时类绑定还没初始化）。
 */
@RemoteGroup({ loadTypertRemote: async () => {
  lazyOnlyLoads += 1;
  return remoteDescriptorsOf(ProbeLazyEndpoint);
} })
class ProbeLazyEndpointDefault extends ProbeLazyEndpoint {
  override async ping(): Promise<string> {
    return "pong";
  }
}

/** 三个假组的宿主行（两种装配共用）。 */
const PROBE_ROWS = [ProbeEndpointDefault, ProbeBothEndpointDefault, ProbeLazyEndpointDefault];

/** 客户端半（`Remote` 与它的传输）。 */
const CLIENT_HALF = [
  ...provideClientConnection(configure(ClientConnectionDefault, { origin: "http://127.0.0.1:1" })),
  ...provideClientRemote(),
];

/**
 * 起一份装配：`halves` 决定装哪一半（宿主执行面 / 客户端 API 面 / 两半都装）。
 *
 * `RemoteHandlersDefault` 给执行面（`handlers.invoke`），`provideClientRemote()` 给 `Remote`（`$mount` 与
 * `remote.<组>`）。入口服务的两个注入都是 optional，所以**任意一半单独装都要成立**。
 * @param halves - 装哪一半。
 * @returns 装配结果。
 */
async function boot(halves: "both" | "host" | "client" = "both"): Promise<App> {
  const app = await bootstrapApplication({
    providers: [
      ...(halves === "host" ? [] : CLIENT_HALF),
      ...(halves === "client" ? [] : [RemoteHandlersDefault]),
      ...PROBE_ROWS,
      ...provideRemoteGroups(),
    ],
    timeoutMs: 15_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

describe("@RemoteGroup 的声明面与装载入口（阶段 0 闭环）", { timeout: 15_000 }, () => {
  test("假组装进 bootstrapApplication：handlers.invoke 通、remote.<组> 可读", async () => {
    const app = await boot();
    await expect(app.get(RemoteHandlers).invoke("probe/rows", { q: "hi" })).resolves.toEqual({
      rows: ["hi:ok"],
    });
    const face = recordOf(propertyOf(app.get(Remote), "probe"), "remote.probe");
    expect(typeof methodOf(face, "rows"), "remote.probe 的调用面与契约同形").toBe("function");
  });

  test("TypertRemote 与 loadTypertRemote 都给：以 TypertRemote 为准", async () => {
    // 归零要在 boot **之前**：这个计数器是模块级的，前面的用例已经装配过一遍（那时两条通道都没有）。
    lazyLoads = 0;
    const app = await boot();
    expect(lazyLoads, "descriptor 在的时候不许走惰性通道").toBe(0);
    const face = recordOf(propertyOf(app.get(Remote), "probeBoth"), "remote.probeBoth");
    expect(typeof methodOf(face, "stat")).toBe("function");
    expect(propertyOf(face, "lazy"), "惰性通道那一份不该被挂上").toBeUndefined();
  });

  test("只给 loadTypertRemote：惰性通道的产物同样能挂（remoteDescriptorsOf 填同一个槽位）", async () => {
    lazyOnlyLoads = 0;
    const app = await boot();
    expect(lazyOnlyLoads, "只有惰性通道时它必须被走过").toBe(1);
    const face = recordOf(propertyOf(app.get(Remote), "probeLazy"), "remote.probeLazy");
    expect(typeof methodOf(face, "ping")).toBe("function");
  });

  test("只有宿主半（没有 Remote）：执行面照常，缺的那一半不报错", async () => {
    const app = await boot("host");
    await expect(app.get(RemoteHandlers).invoke("probe/rows", { q: "host" })).resolves.toEqual({
      rows: ["host:ok"],
    });
  });

  test("只有客户端半（没有 RemoteHandlers）：API 面照常，缺的那一半不报错", async () => {
    const app = await boot("client");
    const face = recordOf(propertyOf(app.get(Remote), "probe"), "remote.probe");
    expect(typeof methodOf(face, "rows")).toBe("function");
  });
});
