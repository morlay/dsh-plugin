// 兜底：页面由我们自己出（注入 HMR），仓库路径明确 404，其余全部交给 vite。
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { inject, Injectable, Logger, type Context, type OnInit } from "@morlay/zephyr";
import { AppEnv, ClientAssets } from "@morlay/zephyr-app";
import { Federation } from "../federation/federation.contract.ts";
import { appBootDirOf } from "../internal/package-root.ts";
import { WebServe } from "./serve.contract.ts";

/** 仓库路径（打包形态下不存在，放过去只会让人在几百条请求里猜）。 */
const REPO_PATH = /^\/(?:packages|vendor|apps|devpackages|node_modules)(?:\/|$)/u;

@Injectable()
export class ServeDefault extends WebServe implements OnInit {
  private readonly appEnv = inject(AppEnv);

  private readonly assets = inject(ClientAssets);

  private readonly federation = inject(Federation);

  private readonly logger = inject(Logger);

  /**
   * 页面骨架所在的目录（应用的 `src/client`）：开发态的页面事实，运行时契约里没有它。
   *
   * getter 而不是字段：字段初始化器在注入就位**之前**跑，`this.appEnv` 那时还是空。
   * @returns 页面目录的绝对路径。
   */
  private get bootDir(): string {
    return appBootDirOf(this.appEnv.values.profileDir);
  }

  /** 页面响应的前置认证（host 的 `connection.authorizeIndex`，负责下发浏览器 cookie）。 */
  private authorizeIndex: ((req: IncomingMessage, res: ServerResponse) => boolean) | undefined;

  /**
   * 接上 host 侧 `connection.authorizeIndex`（上游 `HostConnectionService`）。
   *
   * 页面响应必须下发浏览器 cookie：否则 `/api/remote.mux` 的 upgrade 会被
   * `admitConnection` 判 401（表现为 WebSocket 永久 CONNECTING、列表永远空）。
   * 上游在 `frontend-static` 里做这件事；我们的页面由 vite 出，所以在这里接。
   * @param ctx - 本行上下文。
   */
  onInit(ctx: Context): void {
    // 按名字读（例外见 `.agents/standards/how-to-write.md`「禁止按名字读服务」第 6 条：晚绑定 + host 侧才有的成员）。
    // 名字是我们自己的派生名：宿主面契约**不占**上游 `connection`（两侧可能同 ctx，见 `connection/contract.ts` 头注）。
    const host = ctx.get("zephyr-connection", false) as
      | { authorizeIndex?(req: IncomingMessage, res: ServerResponse, secure?: boolean): boolean }
      | undefined;
    if (host?.authorizeIndex === undefined) return;
    const authorizeIndex = host.authorizeIndex.bind(host);
    this.withAuthorize((req, res) => authorizeIndex(req, res, false));
  }

  /** 装配方可注入页面认证（可选）。 */
  withAuthorize(authorize: (req: IncomingMessage, res: ServerResponse) => boolean): this {
    this.authorizeIndex = authorize;
    return this;
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 桌面形态的请求可能带完整 URL（自定义协议）：先归一成路径。
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(req.url ?? "")) {
      const absolute = new URL(req.url ?? "");
      req.url = `${absolute.pathname}${absolute.search}`;
    }
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    if (path.startsWith("/.well-known/")) {
      res.writeHead(204);
      res.end();
      return;
    }
    if (REPO_PATH.test(path)) {
      this.logger.warn(`[serve] reject repo path ${path} referer=${req.headers.referer ?? "-"}`);
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("这是仓库里的路径（打包形态下不存在）\n");
      return;
    }
    // `node_modules` 里的路径**一律归联邦链**：vite 只该服务仓库源码，三方包走按包预编译的产物。
    // 请求形如 `/@fs/<abs>/node_modules/<pkg>/<subpath>`（pnpm 是 `.../node_modules/.pnpm/<pkg>@<ver>/node_modules/<pkg>/...`）。
    const federated = await this.redirectNodeModules(path, res);
    if (federated) return;
    if (path === "/" || path === "/index.html") {
      await this.replyPage(req, res);
      return;
    }
    if (await this.assets.serve(req, res)) return;
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("client-modules: 前端资产没有这条路由\n");
  }

  /** `/@fs/…/node_modules/<pkg>/…` → 302 到联邦地址（解析不到就交给 vite）。 */
  private async redirectNodeModules(path: string, res: ServerResponse): Promise<boolean> {
    if (!path.startsWith("/@fs/") || !path.includes("/node_modules/")) return false;
    const after = path.slice(path.lastIndexOf("/node_modules/") + "/node_modules/".length);
    const match = /^((?:@[^/]+\/)?[^/]+)\/(.+)$/u.exec(after);
    if (match === null) return false;
    const [, name, subpath] = match;
    if (name === undefined || subpath === undefined) return false;
    const url = await this.federation.depsUrl(`${name}/${subpath}`);
    if (url === undefined) return false;
    res.writeHead(302, { location: url, "cache-control": "no-store" });
    res.end();
    return true;
  }

  private async replyPage(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.authorizeIndex !== undefined && !this.authorizeIndex(req, res)) return;
    const html = await readFile(join(this.bootDir, "index.html"), "utf8").catch(() => undefined);
    if (html === undefined) {
      this.logger.warn(`[serve] 页面骨架读不到：${join(this.bootDir, "index.html")}`);
      res.writeHead(404);
      res.end();
      return;
    }
    // 入口脚本走 `/@fs/<绝对路径>`（vite 的 root 收在 app-boot，相对路径要靠 root 解析）。
    const entryUrl = `/@fs${join(this.bootDir, "index.ts")}`;
    let injected = html.replace(/(src=)"\.\/index\.ts"/, `$1"${entryUrl}"`);
    if (this.assets.hmr) {
      injected = injected.replace(
        "</head>",
        `  <script type="module" src="/@vite/client"></script>\n  </head>`,
      );
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
    res.end(req.method === "HEAD" ? undefined : injected);
  }
}
