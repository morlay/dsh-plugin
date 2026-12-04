// `llm` 组的 **API 契约**：wire 载荷类型、组名与方法面（两端共用，**没有实现**）。
//
// 组名与方法名只在契约类的 `@RemoteGroup` / `@RemoteMethod` 上出现一次；这里只声明形状。
//
// **这里不带 `@deepseek-ai/dsh-llm/remote`**：那份 remote 令牌是浏览器半的**挂载依赖**，归
// `src/ui/llm-endpoint.client.ts`。它一旦出现在这个面上，`@morlay/dsh-agent/endpoint` 的每个消费方
//（包括只做 subagents 转发的客户端）静态闭包里都会拖进 llm 的 zod 表。
import type { LlmRuntime } from "@deepseek-ai/dsh-llm";
// 载荷形状走**契约面**（端点面只许引 contract，不引本包 root）：那三个类型的 home 是
// `llm-vocabulary.contract.ts`。
import type {
  LlmDiscoveredModel,
  LlmModelDiscoveryRequest,
  LlmProviderInfo,
} from "@morlay/dsh-agent/contract";
import { groupNameOf, RemoteGroup, RemoteMethod } from "@morlay/zephyr-app/remote";

/** `llm/listProviders` 的返回值：每条路由的展示元数据。 */
export type LlmListProvidersValue = readonly LlmProviderInfo[];

/** `llm/listConfigurableProviders` 的返回值：可在设置页配置的 provider 目录。 */
export type LlmListConfigurableProvidersValue = readonly {
  readonly provider: string;
  readonly settingsNs: string;
}[];

/** `llm/discoverModels` 的请求：设置命名空间 + 发现请求体（字段全可选，见上游 `LlmModelDiscoveryRequest`）。 */
export interface LlmDiscoverModelsRequest {
  readonly settingsNs: string;
  readonly request: LlmModelDiscoveryRequest;
}

/** `llm/discoverModels` 的返回值：发现到的模型列表。 */
export type LlmDiscoverModelsValue = readonly LlmDiscoveredModel[];

/**
 * 组名（`llm`）：唯一 home 是契约类上的 `@RemoteGroup({ name })`。
 * @returns wire 组名。
 * @throws 契约类漏了装饰器（装配期就该发现，而不是把空组名塞进 deps）。
 */
export function llmGroupName(): string {
  return groupNameOf(LlmEndpoint);
}

/**
 * `llm` 组：模型目录与「替某个设置命名空间去问 provider」。
 *
 * 组名与方法名的家是下面契约类上的 `@RemoteGroup({ name })` / `@RemoteMethod()`：宿主侧的端点行继承它
 * 实现方法。方法签名从上游宿主面（`LlmRuntime`）推（`Parameters<…>` / `ReturnType<…>`）。
 */
@RemoteGroup({ name: "llm" })
export class LlmEndpoint {
  /**
   * 已注册的 provider 目录。
   * @returns 每个适配器声明的 provider 信息。
   */
  @RemoteMethod({ parameters: [] })
  async listProviders(): Promise<ReturnType<LlmRuntime["listProviders"]>> {
    throw new Error("llm/listProviders：契约类未实现（宿主侧要在子类里实现它）");
  }

  /**
   * 可通过配置激活的 provider 路由目录。
   * @returns 目录里每一条的公开面。
   */
  @RemoteMethod({ parameters: [] })
  async listConfigurableProviders(): Promise<ReturnType<LlmRuntime["listConfigurableProviders"]>> {
    throw new Error("llm/listConfigurableProviders：契约类未实现（宿主侧要在子类里实现它）");
  }

  /**
   * 替某个设置命名空间问 provider 有哪些模型。
   * @param _settingsNs - 持有这条 provider 配置的命名空间。
   * @param _request - 发现请求（基址、密钥引用等）。
   * @param _signal - 可选的取消边界。
   * @returns 发现的模型。
   */
  @RemoteMethod({ parameters: ["settingsNs", "request"] })
  async discoverModels(
    _settingsNs: Parameters<LlmRuntime["discoverModels"]>[0],
    _request: Parameters<LlmRuntime["discoverModels"]>[1],
    _signal?: Parameters<LlmRuntime["discoverModels"]>[2],
  ): ReturnType<LlmRuntime["discoverModels"]> {
    throw new Error("llm/discoverModels：契约类未实现（宿主侧要在子类里实现它）");
  }
}
// **没有类型层的方法面守卫**：`@Remote` 是运行期元数据，手写联合（`Pick` + 手抄名单）永远滞后于上游——
// `subagents/selectModelByUser` 就是这么漏成 404 的。对齐只靠两件运行期机制：
// 1. `zephyr-app` 的 `__tests__/remote-contract-methods.spec.ts` 枚举上游 `TYPERT` 的每个 namespace 方法，
//    逐个检查我们的契约类有没有对应方法（上游多一个它就红）；
// 2. `registerRemoteGroup` 的成员检查：标了 `@Remote` 却没有实现直接抛。