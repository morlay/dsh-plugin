// remote 的**浏览器面**：装饰器 + 会话远程实例 + 装配。
//
// 端点面（`src/endpoint/**`）两端共用，所以它写 `@RemoteGroup` / `@RemoteMethod` 与返回类型时
// 只能从这一面取：宿主面（`../../remote/index.ts`）会带进 `RemoteClient` / 注册表 / `MuxServer` 那一串。
// 装饰器本体在契约面（`src/contract/remote-decorators.ts`）：两端共用，走 `/contract` 出口。
// 清单与宿主面 `../../remote/index.ts` 一致；方法装饰器在契约出口已叫 `RemoteMethod`（`Remote` 这个名字
// 归上游装载面契约），所以端点面换说明符就够，装饰器用法不变。
export {
  RemoteClient,
  RemoteGroup,
  RemoteMethod,
  groupNameOf,
  remoteDescriptorsOf,
  remoteGroupBindingOf,
  remoteGroupNameOf,
  remoteGroupOptionsOf,
  remoteMethodParametersOf,
  remoteMethodsOf,
  remoteStreamMethodsOf,
} from "@morlay/zephyr-app/contract";
export type {
  PassThroughCodec,
  RemoteDescriptor,
  RemoteGroupContribution,
  RemoteGroupOptions,
  RemoteMethodOptions,
} from "@morlay/zephyr-app/contract";
// unary 的结果封装是**纯类型**（`RemoteResultWire` / `RemoteFailureWire`）；宿主侧的
// `asRemoteResult` / `failureOf` 不进这一面。
export type { RemoteFailureWire, RemoteResultWire } from "@morlay/zephyr-app/contract";
// 上游 `remote` 动态面的读法与名字（`remote.<group>` 的服务名只从 `remoteNamespaceKey` 算）。
export * from "./dynamic-face.ts";
// 上游 api-gateway 的**流面**（`RemoteStream` 的生命周期 + 载具失败包装）：框架层是它的唯一本地承载者
// （`remote.service.ts` 自己就按它实现流），各域要这三样就从这一面取，不直连上游。
export { RemoteStream, carrierFailure, type RemoteStreamOptions } from "@deepseek-ai/dsh-api-gateway/client";
export * from "./remote.service.ts";
export * from "./remote-transport.contract.ts";
export * from "./remote-transport.ts";
export * from "./mux-transport.service.ts";
export * from "./provide.ts";
