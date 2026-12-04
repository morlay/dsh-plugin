import { dshHomePath } from "@deepseek-ai/dsh-home-paths";
import { ToolRegistrationsDefault } from "@morlay/dsh-agent";
import {
  bootstrapApplication,
  configure,
  type BootstrapOptions,
  type Context,
  type ProviderEntry,
} from "@morlay/zephyr";
import { provideSessionMode, provideSessionModeEndpoints } from "@morlay/session-mode";
import {
  AppEnvDefault,
  provideAppEnv,
  provideRemoteGroups,
  RemoteHandlersDefault,
} from "@morlay/zephyr-app";

/**
 * 本 bundle 装的行清单。
 *
 * 导出只给包内用例看（装配形状是判据）：dsh 运行时从这里只取 `apply` / `name` / `inject` / `rows`。
 */
export const providers = (): readonly ProviderEntry[] => [
  // dsh 专属：部署参数与 Remote 路由表在 dsh 的 profile 里没有装配面，由这一层自带。
  // 排最前：后面的行注入它们，按序 mount 才能取到。
  // 部署参数是 dsh 的 home（DSH_HOME）：值由装配层给，AppEnv 自己不去读环境变量。
  ...provideAppEnv(configure(AppEnvDefault, { dataDir: dshHomePath(), profileDir: dshHomePath() })),
  RemoteHandlersDefault,
  // remote 组的装载入口（紧跟路由表）：`provideSessionModeEndpoints()` 的 `sessionMode/*`
  // 声明的 descriptor 由它 `$mount`，执行面也由它注册。
  ...provideRemoteGroups(),
  // 注册项读口同样是我们的适配行（能力层的 ToolRegistrationsDefault，读上游 tools 契约背后那一面）：
  // 本 bundle 的 SessionScope / ToolGuidance / per-agent 行都注入它，dsh 的 profile 里没人装它。
  ToolRegistrationsDefault,
  // 上下文装配（通道 + 收口）与子代理说明**已经在 provideSessionMode() 里**，这里不再单独装：
  // 同名服务注册两次会当场抛 `service "zephyr-…" has been registered`。
  ...provideSessionMode(),
  ...provideSessionModeEndpoints(),
];

// dsh 行入口：宿主侧（server / host）的行合成一个 cordis 插件；client 是独立出口，不进这里。
// `inject` 只列**本 bundle 之外**的服务：上游 Loader 据此等依赖就绪；本插件自己发布的服务由
// apply 内按序 mount 满足（把它们也列进去 = 等自己，永远不会激活）。
export const name = "session-mode";

export const inject: readonly string[] = [
  "typert",
  "remoteAccess",
  "systemPrompt",
  "tools",
  "skills",
  "agents",
  "sessions",
  "sessionProjections",
  "storageDomain",
];

export async function apply(ctx: Context): Promise<() => Promise<void>> {
  // 多行装配：行与行之间的服务互相可见（令牌表 + 依赖序），并且挂在宿主传入的 ctx 上——
  // dispose 只拆本次装配，不销毁宿主的 ctx。
  const app = await bootstrapApplication({ providers: providers(), ctx: bootstrapContextOf(ctx) });
  return async () => {
    await app.dispose();
  };
}

/** `bootstrapApplication` 要的那一面（上游 `context.ts` 的 `Context`）。 */
type BootstrapContext = NonNullable<BootstrapOptions["ctx"]>;

/**
 * 宿主交进来的 ctx 就是 cordis 的根 ctx。
 *
 * `bootstrapApplication` 收的是上游 `context.ts` 的面（`BootstrapOptions["ctx"]`），而本仓的类型面是
 * `@morlay/zephyr` 的 `Context`——同一个运行期对象、两份类型面（cordis 的方法混入与 `logger` / `reflect`
 * 只在后者上声明得全）。这里按**用得着的成员**校验一次，调用点不再断言。
 * @param value - 宿主传入的 ctx（或 `App.ctx`）。
 * @returns 同一个 ctx，按 `bootstrapApplication` 要的那一面。
 * @throws Error 缺成员时抛。
 */
export function bootstrapContextOf(value: unknown): BootstrapContext {
  if (isBootstrapContext(value)) return value;
  throw new Error(
    "session-mode profile：宿主 ctx 缺 cordis 的方法面（get / provide / on / effect / extend / plugin）",
  );
}

function isBootstrapContext(value: unknown): value is BootstrapContext {
  if (typeof value !== "object" || value === null) return false;
  return ["get", "provide", "on", "effect", "extend", "plugin"].every(
    (member) => typeof Reflect.get(value, member) === "function",
  );
}

// patch 的行声明：只 insert 本包的行。
// 不再 disable 上游默认行——上下文装配与工具说明是上游概念（agent-instructions / system-prompt），
// 没有叫 context-assembler / tool-guidance 的上游行 id，禁了只会得到一条「entry not found」警告且静默无效
// （见票据 04「行 id 核对」）。
export const rows = [
  { insert: [{ id: "session-mode", name: "@morlay/dsh-session-mode-profile" }] },
] as const;
