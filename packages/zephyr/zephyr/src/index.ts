// zephyr 的公开接口：契约与令牌、注入、装配清单、应用入口。
export type {
  Awaitable,
  Context,
  Lifecycle,
  Newable,
  OnDispose,
  OnInit,
  TokenClass,
} from "./injection.ts";
/**
 * 根上下文的符号键（上游 0.2.3 起 `ctx.root` 属性换成 `ctx[Context.root]`）。
 * 用法：`ctx[rootContextKey]`——类型由 cordis 的 `Context` 继承面给出，不是辅助函数。
 */
export { rootContextKey } from "./injection.ts";
/**
 * cordis 的**上下文类**（运行期值，不是上面那个加宽类型）：要自建一份真 ctx 的装配/夹具用它。
 *
 * 为什么从这里出而不是各域直连 `@deepseek-ai/cordis`：容器语义归框架层（上游 `cordis` 只该有一个
 * 本地承载者），各域的 ctx 夹具走这个出口——「谁负责那个上游面」因此只有一处答案。
 */
export { Context as CordisContext } from "@deepseek-ai/cordis/src/context.ts";
export {
  Injectable,
  InjectionToken,
  inject,
  type InjectableOptions,
  type InjectPlaceholder,
  // `inject()` 的返回类型是 `T & Required<T>`；`Required` 是那份 phantom 品牌。生成 `.d.ts` 时要把
  // 它写成具名引用，所以它必须在公开面上（否则 `tsc` 报「inferred type cannot be named」）。
  type Required,
  // **令牌表的内部符号**：`compat` 面要用同一张表（它若是自己打包一份 `token.ts`，就有两张表——
  // `fromCordis` 注册的令牌与 `inject` 查的令牌对不上，直接表现是「没有提供者」）。这些不是
  // 设计给用户的新出口，只是让两个入口共用同一份模块级状态。
  hasTokenMeta,
  injectPlaceholderOf,
  stub,
  kAdapted,
  kFace,
  kMounted,
  kProvider,
  kRowOwner,
  providerOfPlugin,
  rowNameOf,
  serviceNameOf,
  tokenMetaOf,
} from "./token.ts";
export {
  configure,
  provide,
  without,
  type ClassProvider,
  type FactoryProvider,
  type ProviderEntry,
  type ProviderFeature,
  type ProviderList,
  type ValueProvider,
} from "./provider.ts";
export { bootstrapApplication, mountRow, type App, type BootstrapOptions } from "./bootstrap.ts";
// 按 scope 装配：Provider 自己声明 scope（`@Injectable({ scope })`），装配器按它分派、按 scope 分组
// 交还给宿主。scope 的含义由声明方定，装配器只认 symbol。
export { ScopedRows } from "./scoped-rows.ts";
export { Debugger, DebuggerDefault, type DebugSnapshot } from "./debugger.ts";
export { Logger } from "./logger.ts";
export { EventEmitter, type EventOptions, type Next } from "./event-emitter.ts";
