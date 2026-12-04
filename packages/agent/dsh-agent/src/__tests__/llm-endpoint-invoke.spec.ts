// `llm` 组的**注册判据**：宿主侧的实现行必须真的被 `registerRemoteGroup` 挂到 wire 上，且 wire 实参按
// **位置**展开。这一组是「服务层复用上游 controller + API 层契约实现」的形态（`LlmDefault` 直装
// `LlmRuntime`、`LlmEndpointDefault extends LlmEndpoint` 转发），所以判据同时钉住三件事：
// 组名从契约继承（实现类不写名字）、三个方法都注册上、`discoverModels` 收到 `(settingsNs, request)`。
import { LlmDefault } from "@morlay/dsh-agent";
import { LlmEndpointDefault } from "@morlay/dsh-agent/server";
import { bootstrapApplication, type App } from "@morlay/zephyr";
import { AppEnv, RemoteHandlers, RemoteHandlersDefault, provideRemoteGroups } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";

/** 装配根（`AppEnv` 的来源；本 spec 不落盘，只用它把行装起来）。 */
const ROOT = "/dsh-llm-endpoint";

/**
 * 起一套最小装配：接线行（上游 controller）+ API 实现行 + handler 表。
 * @returns 起好的应用。
 */
async function boot(): Promise<App> {
  const app = await bootstrapApplication({
    providers: [
      { provide: AppEnv, useValue: createTestingAppEnv({ root: ROOT }) },
      RemoteHandlersDefault,
      LlmDefault,
      LlmEndpointDefault,
      ...provideRemoteGroups(),
    ],
    timeoutMs: 10_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

describe("llm/* 的注册与 wire 形参", { timeout: 30_000 }, () => {
  test("三个方法都注册上了：零参的回空目录，`discoverModels` 按位置收两个实参", async () => {
    const app = await boot();
    const handlers = app.get(RemoteHandlers);
    await expect(handlers.invoke("llm/listProviders", {})).resolves.toEqual([]);
    await expect(handlers.invoke("llm/listConfigurableProviders", {})).resolves.toEqual([]);
    // 没有注册 discovery 的命名空间由上游拒（`NO_DISCOVERY`）：它同时证明三件事——
    // 端点被注册、转发到了服务层、`settingsNs` 按位置到了第一个形参。
    const error = await handlers
      .invoke("llm/discoverModels", { settingsNs: "llm-nobody", request: { provider: "openai" } })
      .then(
        () => new Error("应当抛错"),
        (thrown: unknown) => thrown,
      );
    expect(Reflect.get(Object(error), "code")).toBe("NO_DISCOVERY");
    const message = error instanceof Error ? error.message : String(error);
    expect(message).toContain("llm-nobody");
  });

  test("组名从契约继承（实现类写 `@RemoteGroup()`，不写名字）", async () => {
    const app = await boot();
    // 注册时组名取不到会直接抛，能起来就说明 `remoteGroupNameOf` 沿原型链找到了契约上的 `llm`。
    await expect(app.get(RemoteHandlers).invoke("llm/listProviders", {})).resolves.toEqual([]);
  });
});