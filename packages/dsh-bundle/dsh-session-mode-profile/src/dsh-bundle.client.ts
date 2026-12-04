// client 行（dsh 的浏览器半）：与宿主侧同一条装配形状，只是挂在 client ctx 上。
import { bootstrapApplication, type BootstrapOptions, type Context } from "@morlay/zephyr";
import type { ProviderEntry } from "@morlay/zephyr";
import { provideClientConnection, provideRemoteTransport } from "@morlay/zephyr-app/client";
import { provideSessionModeUi } from "@morlay/session-mode/ui";

/**
 * 客户端装配清单：**传输（我们自己的）** + 本 bundle 的业务行。
 *
 * 判据（`src/__tests__/self-sufficiency.spec.ts`）直接 boot 这一份——测试与发布线装的是同一个东西。
 * @returns 清单。
 */
export const clientProviders = (): readonly ProviderEntry[] => [
  ...provideClientConnection(),
  ...provideRemoteTransport(),
  ...provideSessionModeUi(),
];

export const name = "ui-session-mode";

// `inject` 手写：浏览器上下文里能等到的只有**上游 client 行发布的服务**（宿主装了哪些行只有运行时知道，
// 这里推不出来）。两件事不要混：`package.json` 的 `dsh.client.inject` 是包名与模块加载顺序，
// 这一份是 cordis 服务注入、fiber 的激活顺序——留空就会在宿主的上游行之前 apply，预检报「没有提供者」。
// 只列**本 bundle 之外**的服务：`clientProviders()` 自己装的那些（`client-connection` / `remote-transport`）
// 写进来 = 等自己，永远不会激活。
export const inject: readonly string[] = [
  // 上游 `dsh-client-locale`：`ctx.provide("locale", …)`（`client/locale/src/client/index.ts`）——字典面要它。
  "locale",
  // 上游 gateway 的 client 半：`super(ctx, "remote")`（`api/gateway/src/client/index.ts`）——端点客户端的转发目标。
  "remote",
  // 上游 `ui-sidebar-right`：`ctx.reflect.provide("sidebarRightTabs", tabs)`（`client/index.ts`）——tab 注册表。
  "sidebarRightTabs",
  // 上游 `ui-renderer` 的槽注册表：`super(ctx, "slots")`（`client/registry.ts`）。
  "slots",
];

export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const app = await bootstrapApplication({ providers: clientProviders(), ctx: contextOf(ctx) });
  return async () => {
    await app.dispose();
  };
}

/** `bootstrapApplication` 要的那一面（上游 `context.ts` 的 `Context`）。 */
type BootstrapContext = NonNullable<BootstrapOptions["ctx"]>;

/**
 * 宿主交进来的 ctx 就是 cordis 的根 ctx（与宿主半同一处境：同一个对象、两份类型面）。
 *
 * 浏览器半不 import `./dsh-bundle.ts`（那会把宿主半的依赖拖进浏览器包），所以这一份写在这里。
 * @param value - 宿主传入的 ctx。
 * @returns 同一个 ctx，按 `bootstrapApplication` 要的那一面。
 * @throws Error 缺成员时抛。
 */
function contextOf(value: unknown): BootstrapContext {
  if (isBootstrapContext(value)) return value;
  throw new Error(
    "session-mode profile（client）：宿主 ctx 缺 cordis 的方法面（get / provide / on / effect / extend / plugin）",
  );
}

function isBootstrapContext(value: unknown): value is BootstrapContext {
  if (typeof value !== "object" || value === null) return false;
  return ["get", "provide", "on", "effect", "extend", "plugin"].every(
    (member) => typeof Reflect.get(value, member) === "function",
  );
}
