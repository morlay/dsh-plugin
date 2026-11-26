// client 行（dsh 的浏览器半）：与宿主侧同一条装配形状，只是挂在 client ctx 上。
import { bootstrapApplication, type Context } from "@morlay/zephyr";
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

export const inject: readonly string[] = [];

export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const app = await bootstrapApplication({ providers: clientProviders(), ctx: ctx as never });
  return async () => {
    await app.dispose();
  };
}
