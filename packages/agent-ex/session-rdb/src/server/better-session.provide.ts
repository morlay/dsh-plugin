import { provide } from "@morlay/zephyr";
import { SessionDerivedStateRdb } from "../data/store/derived-state.ts";
import { SessionProjectionCacheRdb } from "../storage/projection-cache.service.ts";
import { StorageTakeoverDefault } from "../storage/storage-takeover.service.ts";
import { SessionPersistenceRdb } from "../admin/store.ts";
import { SessionQueryRdb } from "../admin/query.ts";
import { SessionListMetadataProjection } from "./session-list-metadata.projection.ts";
import { SessionAdminEndpointDefault } from "./session-admin-endpoint.service.ts";
import { SessionAgentControlDefault } from "./session-agent-control.service.ts";

/**
 * 会话这一面：RDB 落盘、storage KV 后端接管、派生状态失效、查询与两组 wire 端点。
 *
 * **一个面一个函数**：行清单在这里写全，装配面只写这一句。要改哪条行的配置用 `configure(实现类, …)`，
 * 要剔哪条用 `without(实现类)`——那是调用方的 feature，不是清单的事（zephyr 的 `provide(list, [defaults])`
 * 就是为这件事存在的）。
 *
 * 顺序即依赖：
 * - 持久化最前：storage 接管、投影检查点、查询全都读它。**派生状态行是例外**：它把失效钩子交给持久化
 *   行，两条注入边成环，内核跳过回边后它排到持久化行之前——两边都只在调用时用对方（持久化行只在整段
 *   替换日志之后读那个钩子），所以这个换位无害；
 * - storage 接管紧随：它按 `sessionPersistence.storageRepository()` 拿**同一个库**的句柄。它必须在
 *   **任何会 open storage 域的行**之前（目前是 `Workspace`：上游 workspace 插件在自己的 init 里就
 *   `storageDomain.open("workspace")`，那时 `rdb` 还没注册就是
 *   `storage backend 'rdb' is not registered (registered: none)`）。装配序由内核按注入边排，
 *   所以本包的会话行**不注入任何 workspace 域的东西**——跨域动作住编排层；
 * - 投影检查点排在接管之后：检查点行与 KV 域落同一个库（截断与复位要跨得起来）；
 * - 两组端点最后：它们只转发到上面那些实现。
 */
export const provideBetterSession = provide([
  SessionPersistenceRdb,
  // KV 域（workspace / session_projcache …）也落进同一个库：不装它，`<dataDir>/storages/*.json`
  // 会继续被创建与写入。它要 `ctx.storage` 那个 hub，装配面同时装 `provideStorage()`；
  // 测试用 `provideBetterSession(without(StorageTakeoverDefault))` 剔掉。
  StorageTakeoverDefault,
  // 投影检查点（`sessionProjectionCache`）：列表页的零 I/O 快照、冷读的 fold 种子、整段替换后的截断。
  // 上游按驼峰读这个名字（`@Injectable({ name })` 别名），所以它与 KV 版契约不同名，可并存但不该并存
  // ——检查点必须与会话日志同库（KV 版是 json 后端时代的第二条写路径）。
  SessionProjectionCacheRdb,
  SessionDerivedStateRdb,
  SessionQueryRdb,
  // 列表元数据投影（`blank` / `lastPromptAt`）：查询实现换成本包之后，这份注册得由装配面补（见该文件）。
  SessionListMetadataProjection,
  // 运行中 agent 的目录面：管理面的「整理」与导入要先停住正在跑的 agent。
  // 这一行按**契约令牌**注入上游目录（`inject.optional(AgentDirectory)`），所以它必须在同一份
  // bootstrap 清单里，并且由那份清单的**拓扑排序**排在目录适配行之后——`inject.optional` 也参与
  // 排序（它不是"可以不按依赖序"）。目录缺席时注入得到 `undefined`，本行退化成"只重写日志"。
  SessionAgentControlDefault,
  // wire 端点跟着这一面走：它们只转发到上面的实现，分开装只会多一个漏装的机会。
  SessionAdminEndpointDefault,
]);
