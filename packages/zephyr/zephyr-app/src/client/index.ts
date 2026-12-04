// 前端面的**装配入口**：只导出装配模块与跨包要用的契约。
//
// 服务的实现（`slots.service`/`ui-renderer.service`/`resources.service`…）**不从这里出**：
// 它们深引上游源码（`.../src/client/*.tsx`），只在装配内部用；入口导出它们会让消费方把整条
// 实现链（含深引）拖进自己的模块图——在非 vite 环境（如 vitest）里会直接解析失败。
export * from "./provide.ts";
export * from "./bootstrap-client.ts";
export { attachHotDispose, type HotContext } from "./dev-hmr/hot-dispose.ts";
// 契约覆盖判据（`AssertCoveredStrict` / `AssertTrue`）：**只有类型**，浏览器半的契约也用它守
// 「上游有而契约没列的成员」与「同名成员的签名对不上」。从包根进 = 拖宿主图（`home-paths` / 装配链），
// 所以浏览器半从这里取。
export type {
  AssertCoveredStrict,
  AssertTrue,
  AssertWireFace,
  ExtraWireMembers,
  MismatchedWireMembers,
  Unassignable,
  Uncovered,
} from "@morlay/zephyr-app/contract";
export * from "@morlay/zephyr-app/contract";
export { provideClientConnection } from "./connection/provide.ts";
export { ClientConnectionDefault } from "./connection/connection.service.ts";
export * from "@morlay/zephyr-app/contract";
// unary 的结果封装（纯类型）：界面拿远程方法的返回形状时用它，不必经宿主面 `@morlay/zephyr-app/remote`。
export type { RemoteFailureWire, RemoteResultWire } from "@morlay/zephyr-app/contract";
export * from "./remote/remote-transport.ts";
// 传输契约与它的生产实现行：转发层注入 `RemoteTransport`，装配面用 `provideRemoteTransport()`。
export * from "./remote/remote-transport.contract.ts";
export * from "./remote/mux-transport.service.ts";
export * from "./remote/scope-resolver.contract.ts";
export * from "./remote/provide.ts";
// remote 组的装载入口：**两端共用同一行**（宿主半注册执行面、浏览器半 `$mount` API 面，
// 缺哪一半只做另一半，见 `RemoteGroupsDefault`）。从这一面出是因为浏览器半不能引包根
// （包根带 `home-paths` 那类 node 依赖），而装配清单要在两端各装一次同一条。
export { RemoteGroupsDefault } from "../api-remotes/remote-groups.service.ts";
export { provideRemoteGroups } from "../api-remotes/provide.ts";
// 装配面要在清单里按实现类定位/剔除这两行（`configure` / `without`），所以实现类也要出。
export { RemoteDefault } from "./remote/remote.service.ts";
// 投影的**通用容器**（键 → 值 + seq 语义）：框架只给这个，不解释任何命名空间。
// 「哪条流喂它」属于各域（本仓的 `session/control` 中继在 `@morlay/dsh-conversation/ui`）。
export { ProjectionValueStore, type ProjectionFace } from "./projections/projection-store.ts";
// `@Remote`（方法装饰器）**不在这里导出**：`Remote` 这个名字是上游装载面契约。
// 需要它的业务包从子路径拿：`@morlay/zephyr-app/client/remote`。
// 两端共用的词汇在契约面（装饰器本体 `src/contract/remote-decorators.ts`）：面入口纪律不许 `src/client/**`
// 自引 `@morlay/zephyr-app/remote*`（那是宿主桶），走 `/contract` 是「走出口」的那条路。
export { RemoteGroup, remoteGroupNameOf } from "@morlay/zephyr-app/contract";
export {
  Slot,
  SlotContribution,
  applySlotDeclaration,
  slotDeclarationOf,
} from "./renderer/slot.decorator.ts";
export { SlotProvider, SlotView, SlotViewBase, slotViewOf } from "./renderer/slot-view.tsx";
// 「位置名只有运行期才知道」的注册口：`register` 是按 key 推断 props 的类型面（key 必须写死），装配器与
// 装饰器那条路走的是上游的**擦除面**。适配与形状校验在 `slot-registration.ts` 里做一次，装配方不必各自
// 用 `as never` 抹平——dsh 的 bundle 声明上游位置（key 来自别的包）就是这一类调用方。
export {
  registerAtRuntime,
  registerFactoryAtRuntime,
  type RuntimeSlotEntry,
  type SlotEntryChildSpec,
} from "./renderer/slot-registration.ts";
export { View, ViewScope, positionNameOf, viewRegistrationOf } from "./renderer/view.tsx";
export * from "./renderer/slots.contract.ts";
export * from "./renderer/slot-ledger.contract.ts";
export * from "./renderer/slot-scopes.contract.ts";
// 兜底**通用** root 标准源（名字来自上游 `AppFrame` 的硬编码）：最小装配装上它，AppFrame 就能渲染。
// 业务兜底（`session` scope 与 root 源的真实实现）归业务域，框架不再导出。
export { RootStandardFallback, absentRootStandard } from "./renderer/root-standard-fallback.ts";
export * from "./renderer/provide.ts";
export * from "./renderer/ui-renderer.contract.ts";
// 契约**本体**显式列名导出：`*Covered` / `*NoExtra` 那类守卫是**判据**、不是 API，
// 留在契约文件内部（仓内要引用时直接引文件）。公开出口多一个类型，就是多一处要向后兼容的东西。
export { Resources } from "./resources/resources.contract.ts";
export * from "./remote-access/remote-access.contract.ts";
export {
  Locale,
  type LocaleDict,
  type LocaleDicts,
  type LocaleSnapshot,
} from "./locale/locale.contract.ts";
export { FileDragDefault } from "./file-drag/file-drag.service.ts";
export { ConfigForms } from "./settings/config-forms.contract.ts";
export { Shortcuts } from "./shortcuts/shortcuts.contract.ts";
export { Theme } from "./theme/theme.contract.ts";
export { provideTheme } from "./theme/provide.ts";
// 与 theme / layout / sidebar-right 同一档：非全链装配也要能装真 `Locale`
// （不然只能整条 `provideClientChain()`——那条还要 DOM——或者伪造 `Locale`，见
// `.agents/standards/how-to-verify.md` 的「禁止实现整个契约的替身」）。
export { provideLocale } from "./locale/provide.ts";
export { provideLayout } from "./layout/provide.ts";
export { provideSidebarRight } from "./sidebar-right/sidebar-right.provide.ts";
// 装配面要 `configure(SidebarRightDefault, { onScreenScope })`：实现类与配置类型都要出。
export {
  SidebarRightDefault,
  type SidebarRightConfig,
} from "./sidebar-right/controller.service.ts";
export { ConfigFormsInMemory } from "./settings/config-forms.fake.ts";
export { Layout } from "./layout/layout.contract.ts";
// 响应式行：`useMediaQuery` / `useMobile` 的 owner（上游六个 client 行的 inject 前置）。
export { UiResponsive } from "./ui-responsive/ui-responsive.contract.ts";
export { UiResponsiveDefault } from "./ui-responsive/ui-responsive.service.ts";
export { provideUiResponsive } from "./ui-responsive/provide.ts";
// 右侧栏是应用框架的位：导航面与 tab 类型注册表都由框架 app 出令牌，各域的 UI 行只认它们。
export {
  SidebarRight,
  SidebarRightRow,
  type SidebarRightFace,
  type SidebarRightSurfaces,
} from "./sidebar-right/sidebar-right.contract.ts";
export {
  SidebarRightTabs,
  type SidebarRightTabsFace,
} from "./sidebar-right/sidebar-right-tabs.contract.ts";
// 内核句柄：`face` 从上面的上游投影契约移出后独立成它（红线④的方向②），取实例的消费方只认这一个。
export { SidebarRightTabsHandle } from "./sidebar-right/sidebar-right-tabs-handle.contract.ts";
// 装配面要按实现类定位这一行（configure / without），所以实现类也出。
export {
  SidebarRightTabsDefault,
  SidebarRightTabsHandleDefault,
} from "./sidebar-right/tabs.service.ts";
export { SettingsSchema } from "./settings/settings-schema.contract.ts";
export { SettingsSchemaDefault } from "./settings/settings-schema.service.ts";
// `localStorage` / `sessionStorage` 的代理（同步内存真源 + IndexedDB 异步落盘）。
export {
  idbStorageBackend,
  installMemoryStorage,
  installStorageShim,
  type StorageBackend,
  type StorageShim,
  type StorageShimResult,
  type StorageStore,
} from "./storage-shim/storage-shim.service.ts";
export { ContextMenus } from "./context-menus/context-menus.contract.ts";
// 浏览器侧的「同步配置」桩：没有 Host 同步通道的装配给上游 client 行用它（见 `synced-config.ts`）。
export { fixedSyncedConfig, fixedSyncedRef } from "./synced-config/synced-config.ts";
