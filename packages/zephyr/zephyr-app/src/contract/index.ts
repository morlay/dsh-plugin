// 两半共用的契约面：**一个出口**，host 与 client 都从这里取。
//
// 为什么单开一个出口：`src/client/**` 这类子入口面里的共享契约必须走包出口，而这几个契约又被 host
// 半（`src/api-gateway/**`、`src/index.ts`）用着——从包根取会把整个 host 桶拖进浏览器产物。
// 本出口只放**契约与纯类型工具**：不含实现、不含宿主依赖，浏览器半引用它是安全的。
export * from "../connection/contract.ts";
export * from "../connection/client.contract.ts";
export * from "../contract-coverage.ts";
// 外部形状的读口（`isRecord` / `propertyOf` / `recordOf` / `callableOf` 这些判据）：三个面都要它。
// 契约面（`remote-decorators.ts` 读反射）、宿主面（`api-gateway` / `web` / `connection`）、测试面。
// 放这里而不是 `client/shape.ts`：`client` 是**浏览器专属**的子出口，宿主面引它等于把渲染链拖进宿主
// 进程（面矩阵里 `server → client` 也是红的）。`client/shape.ts` 保留为一行转发，给浏览器面内部用。
export * from "./shape.ts";
export * from "../remote/remote-result.ts";
export * from "../remote/remote.contract.ts";
// 两端共用的运行时注册表契约（宿主：descriptor 登记与分派；浏览器：`contexts` 把 `agentId` 换回作用域）。
export { Typert } from "../typert/typert.contract.ts";
// 上游 `dsh-client-ui-slots` 的**槽位词汇**（props 派生、运行时 props、翻译 NS、标准源绑定）：渲染器与
// slot 机制都在本包，所以这一面是那个上游面的本地承载者；`zephyr-ui` 与各域要这些类型就从这里取。
export type {
  FactoryComponentPropsOf,
  InjectFace,
  PropsRenderFactories,
  PropsRuntime,
  RootStandardSourceContribution,
  SlotScopeAdapter,
  StandardSourceBinding,
  Translate,
  TranslateNS,
} from "@deepseek-ai/dsh-client-ui-slots/client";
// `@RemoteGroup` / `@Remote`：**两端共用**的词汇（宿主注册、浏览器与端点面声明）。它是装饰器实现而不是纯
// 类型，所以本体就在契约面（`./remote-decorators.ts`）——浏览器半（`./client/remote`）与各包端点面都从
// 这个出口取，宿主面 `./remote/decorators` 反过来转出这里。
//
// **显式列名，不用 `export *`**：装饰器的 `Remote` 与本出口的契约类 `Remote`（`remote.contract.ts`）同名，
// 两条 `export *` 撞名时 TS 会把该名字从出口里静默丢掉。方法装饰器沿用宿主面的那个别名 `RemoteMethod`
// （`Remote` 这个名字在两端都属于上游装载面契约）。
export {
  Remote as RemoteMethod,
  RemoteClient,
  RemoteGroup,
  groupNameOf,
  isRemoteGroupHost,
  kRemoteGroupHost,
  remoteDescriptorsOf,
  remoteGroupBindingOf,
  remoteGroupNameOf,
  remoteGroupOptionsOf,
  remoteMethodParametersOf,
  remoteMethodsOf,
  remoteStreamMethodsOf,
} from "./remote-decorators.ts";
export type {
  PassThroughCodec,
  RemoteDescriptor,
  RemoteGroupContribution,
  RemoteGroupOptions,
  RemoteMethodOptions,
} from "./remote-decorators.ts";
