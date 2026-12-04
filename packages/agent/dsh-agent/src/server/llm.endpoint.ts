// `llm` 组的**宿主侧**：API 契约的实现（`extends LlmEndpoint`）+ 这一组的 descriptor 声明。
//
// 实现方法只是转发到**服务层**（`inject(Llm)`，那是包根的接线行 `LlmDefault` 直装的上游 controller）——
// 这一层薄转发不是重复：服务层复用上游（`fromCordis(Llm, LlmRuntime)`），API 层用契约 + 转发。
//
// 组名与方法名都从契约继承：`@RemoteGroup()` 不写名字、`override` 的方法不改名，
// `remoteGroupNameOf` 沿原型链取（实现类自己再写一遍名字就是第二个 home，写歪只在运行期成 404）。
//
// **这里不注册**：执行面（`<组>/<方法>` 可调）与 API 面（`remote.<组>`）由装载入口 `RemoteGroupsDefault`
// （装配清单里的 `provideRemoteGroups()`）读 `@RemoteGroup` 的声明统一做。
import { provide, inject, Injectable } from "@morlay/zephyr";
import { RemoteGroup } from "@morlay/zephyr-app/remote";

import { LlmEndpoint } from "@morlay/dsh-agent/endpoint";
import { Llm } from "@morlay/dsh-agent/contract";

/** `llm` 组的宿主实现。 */
@RemoteGroup()
@Injectable()
export class LlmEndpointDefault extends LlmEndpoint {
  private readonly llm = inject(Llm);

  /** 全部已注册适配器的路由元数据（裸值；失败是异常）。 */
  override async listProviders(): Promise<ReturnType<Llm["listProviders"]>> {
    return this.llm.listProviders();
  }

  /** 可在设置页配置的 provider 目录（含各自的设置命名空间）。 */
  override async listConfigurableProviders(): Promise<ReturnType<Llm["listConfigurableProviders"]>> {
    return this.llm.listConfigurableProviders();
  }

  /**
   * 为一个设置命名空间发现模型。
   *
   * wire 是**两个位置形参**（`settingsNs` / `request`，见上游 `llm/lib/typert.host.ts:55-76` 的
   * `parameters`）；位置语义由契约上的 `@RemoteMethod({ parameters })` 声明，宿主按名字取实参
   * （`registerRemoteGroup` 的 `argsOf`）。dsh 形态还有第二条路径：上游从**实现方法的形参名**推断 wire
   * 参数（`register.ts` 的 `markUpstreamSrc`），所以这两个形参名不能随手改。
   * @param settingsNs - 设置命名空间（wire 名 `settingsNs`）。
   * @param request - 发现请求体（wire 名 `request`）。
   * @returns 发现到的模型列表。
   */
  override async discoverModels(
    settingsNs: Parameters<Llm["discoverModels"]>[0],
    request: Parameters<Llm["discoverModels"]>[1],
  ): ReturnType<Llm["discoverModels"]> {
    // wire 的形状由网关按 descriptor 校验（strict codec）；到这里就是上游那份请求类型，直接转发。
    return this.llm.discoverModels(settingsNs, request);
  }
}

/** `llm` 组的宿主侧装配：API 实现行（组名、方法与 descriptor 都写在它的 `@RemoteGroup` 上）。 */
export const provideLlmEndpoint = provide([LlmEndpointDefault]);