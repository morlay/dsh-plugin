// 本 bundle 的行入口（宿主半）：`rows` 就是 dsh 的行声明，`just build` 把它生成 `dist/cordis.patch.yml`；
// 浏览器半在 `src/dsh-bundle.client.ts`（`dsh.client`），是独立出口，不进这里。
//
// **配置为什么是 `apply` 的第二参**：上游 Loader 把 profile 里这一行的 `config` 直接交给插件
// （`vendor/deepseek-harness/vendor/loader/src/config/entry.ts` 的 `registry.plugin(plugin, options.config)`
// → `vendor/deepseek-harness/vendor/cordis/src/fiber.ts` 的 `runtime.callback(this.ctx, config)`）。
// 上游插件还可以导出 `Config`，但那个键是**校验 schema**（`runtime.Config['~standard'].validate`），
// 不负责把配置交给行；本包导出的是 TypeScript 的 `type Config`（编译期擦除，运行期没有 `Config` 键），
// 所以入口必须收第二参——不收，用户写的 `config` 静默不生效。
//
// **配置形状不在本包定义**：就是 `@morlay/session-rdb` 的 `RdbConfig`（sqlite / postgres 两个方言），
// 本包的 `Config` 是它的转出（见下）。patch 里摆的默认值与行的默认值是同一份（`row-config.spec.ts` 钉住）。
import { dshHomePath } from "@deepseek-ai/dsh-home-paths";
import { SessionPersistenceRdb, type RdbConfig } from "@morlay/session-rdb";
import { bootstrapApplication, configure, type Context, type ProviderEntry } from "@morlay/zephyr";
import { provideBetterSession, provideSessionBalance } from "@morlay/session-rdb/server";
import {
  AppEnvDefault,
  provideAppEnv,
  provideRemoteGroups,
  RemoteHandlersDefault,
} from "@morlay/zephyr-app";

/**
 * 本行的配置：会话落盘后端的方言与连接参数。
 *
 * 转出 `@morlay/session-rdb` 的 `RdbConfig`，这里**不另定义形状**——行与它的配置同属那个扩展。
 */
export type Config = RdbConfig;

const providers = (config?: Config): readonly ProviderEntry[] => [
  // dsh 专属：部署参数与 Remote 路由表在 dsh 的 profile 里没有装配面，由这一层自带。
  // 排最前：后面的行注入它们，按序 mount 才能取到。
  // 部署参数是 dsh 的 home（DSH_HOME）：值由装配层给，AppEnv 自己不去读环境变量。
  ...provideAppEnv(configure(AppEnvDefault, { dataDir: dshHomePath(), profileDir: dshHomePath() })),
  RemoteHandlersDefault,
  // remote 组的装载入口（紧跟路由表）：本 bundle 的行里带 `@RemoteGroup` 声明的那些由它统一注册。
  ...provideRemoteGroups(),
  // 行配置是调用方的 feature（`configure(实现类, patch)`），不是清单的事。
  // 空分支的适用面只剩两类：仓内直接调 `providers()`（用例）、以及行没有 config 的装配——
  // dsh 形态不是这两类：`rows` 的 insert 行带着默认值，Loader 每次都把那份 config 传进来。
  ...provideBetterSession(
    ...(config === undefined ? [] : [configure(SessionPersistenceRdb, config)]),
  ),
  ...provideSessionBalance(),
];

// dsh 行入口：宿主侧（server / host）的行合成一个 cordis 插件；client 是独立出口，不进这里。
// `inject` 只列**本 bundle 之外**的服务：上游 Loader 据此等依赖就绪；本插件自己发布的服务由
// apply 内按序 mount 满足（把它们也列进去 = 等自己，永远不会激活）。
export const name = "better-session";

export const inject: readonly string[] = [
  "typert",
  "remoteAccess",
  "sessions",
  "storage",
  "sessionProjections",
  "agents",
];

/**
 * 本行的入口：装起整份清单，返回只拆本次装配的 dispose。
 *
 * @param ctx - 宿主 ctx。
 * @param config - profile 里本行的 `config`（上游 Loader 作为第二参传入）；省略时用域默认值（sqlite）。
 * @returns 拆装配的函数。
 */
export async function apply(ctx: Context, config?: Config): Promise<() => Promise<void>> {
  // 多行装配：行与行之间的服务互相可见（令牌表 + 依赖序），并且挂在宿主传入的 ctx 上——
  // dispose 只拆本次装配，不销毁宿主的 ctx。
  const app = await bootstrapApplication({ providers: providers(config), ctx });
  return async () => {
    await app.dispose();
  };
}

// patch 的行声明：本包**替换**上游的默认实现——jsonl 落盘、json KV 后端、sqlite 查询、KV 版投影缓存
// 全部关掉，由上面那些 rdb 行接管。行 id 是上游默认行的 id（装配清单里的键），不是我们的类名。
export const rows = [
  { id: "session-persistence-jsonl", disabled: true },
  { id: "storage-json", disabled: true },
  { id: "session-query-sqlite", disabled: true },
  { id: "session-projection-cache", disabled: true },
  // 后端换成 rdb：`storage-json` 被 disable 之后，domain 的默认路由还指向 json 会 open 失败。
  { id: "storage-domain", config: { backend: "rdb" } },
  // 默认值写在 patch 里、不留给 `SessionPersistenceRdb.static Config`：用户看得见这行可配、要配哪些键。
  // 用户层的覆盖是**整体替换**（上游 `include/src/patch.ts` 逐键赋值），所以这里摆的是完整形状。
  // 这里不摆 `path`：省略时落点由运行时的 `AppEnv.dataDir`（本 bundle 用 `dshHomePath()` 给的）决定，
  // 构建期不碰任何路径。
  {
    insert: [{ id: "better-session", name: "@morlay/better-session", config: { type: "sqlite" } }],
  },
] as const;
