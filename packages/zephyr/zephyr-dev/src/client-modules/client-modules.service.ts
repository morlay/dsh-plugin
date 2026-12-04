// 装配：`prefix /_zephyr/@modules` → Federation；`fallback` → WebServe；`upgrade /_zephyr/hmr` → vite 的 ws。
//
// **remote 组不在这里装**：`@RemoteGroup` 的 descriptor 由装配清单里的 `provideRemoteGroups()`
// （`RemoteGroupsDefault`）统一读并 `$mount`。这一行曾经 `inject.all(RemoteDescriptor)` + `mountRemotes`
// ——那套机制已退场：组名只写在装饰器上，登记方再手抄一条 descriptor 是第二处 home。
import { inject, Injectable, Logger, type Context } from "@morlay/zephyr";
import { WebServer } from "@morlay/zephyr-app";
import { WebServe } from "../http/serve.contract.ts";
import { FEDERATION_PREFIX, HMR_PATH } from "../internal/hmr-path.ts";
import { Federation } from "../federation/federation.contract.ts";
import { ClientModules } from "./client-modules.contract.ts";
import { ViteHandoff } from "../vite-handoff/vite-handoff.contract.ts";

/** 联邦地址的前缀（`/_zephyr/@modules/<pkg>@<ver>/<file>`）。 */

@Injectable()
export class ClientModulesDefault extends ClientModules {
  private readonly federation = inject(Federation);

  private readonly serve = inject(WebServe);

  private readonly vite = inject(ViteHandoff);

  private readonly logger = inject(Logger);

  private readonly webServer = inject(WebServer);

  private installed: (() => Promise<void>) | undefined;

  async install(): Promise<() => Promise<void>> {
    const disposePrefix = this.webServer.register({
      kind: "prefix",
      path: FEDERATION_PREFIX,
      handler: async (req, res) => {
        await this.federation.serve(req.url ?? "", req, res);
      },
    });
    const disposeFallback = this.webServer.registerFallback((req, res) =>
      this.serve.handle(req, res),
    );
    // HMR 的 upgrade：宿主 webserver 对**未注册**的路径会直接 destroy socket，所以这里必须注册一条
    // （否则 vite 的监听器还没机会跑，socket 已经断了）。handler 是空实现——真正完成握手的是 vite
    // 在同一个 http server 上的 upgrade 监听器（`hmr.server` + `vite-hmr` protocol）。
    const disposeUpgrade = this.webServer.registerUpgrade({
      path: HMR_PATH,
      handler: () => {},
    });
    // 路由表在**装配收尾**打印：只有这里知道路由是否都注册完了（`WebRuntimeService` 在前，表还是空的）。
    for (const route of this.webServer.routesOf()) {
      this.logger.info("[routes] %s %s", route.kind, route.path);
    }
    return async () => {
      disposeUpgrade();
      disposeFallback();
      disposePrefix();
    };
  }

  protected async onInit(_ctx: Context): Promise<void> {
    this.installed = await this.install();
  }

  async onDispose(): Promise<void> {
    await this.installed?.();
    this.installed = undefined;
  }
}
