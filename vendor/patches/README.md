# vendor/patches

上游 `vendor/deepseek-harness` 的本地补丁（打补丁的顺序与理由在 [`../steps.ts`](../steps.ts)）。目录按**一组任务 / 一个主题**分，不按域分——**一个目录 = 一件事**。这张表回答四件事：叫什么、做什么、什么时候能删、**关联哪条债**。

「关联债」是这张表的主键：补丁之所以存在，要么是**等上游**（有债），要么是**构建适配的固有成本**（非债，写 `—`）。新增补丁必须同时立债或写明为什么不是债。

## `build-adaptation/` —— 让上游源码在本仓能跑

本仓的源码面口径与上游默认不同（根 tsconfig 开 `experimentalDecorators`、转译器只由部署侧注入、联邦产物按 ESM 具名面消费、测试环境里没有 `file://`）；这四条把差异挡在上游源码边上，不动上游的行为契约。

| 补丁 | 做什么 | 销账条件 | 关联债 |
| --- | --- | --- | --- |
| `build-adaptation/decorator-dual-protocol` | 上游写端的两套装饰器（typert `Remote` / cordis `Inject`）同时接受 TC39 与 legacy 两种调用约定（类型面同样），因为本仓根 tsconfig 开着 `experimentalDecorators` | 上游自己支持双协议时删 | —（构建适配，非债） |
| `build-adaptation/source-loader` | 上游 PTC `node-script` 子进程的源码面转译器只由部署侧注入（`DSH_SOURCE_LOADER`），缺了就抛出说清楚的错、不回落到 `tsx`；并带桌面部署接缝（`DSH_PTC_ELECTRON_RUN_AS_NODE` 时透传 `ELECTRON_RUN_AS_NODE`，否则子进程按应用启动） | 上游自己接受外部 loader 注入时删 | —（构建适配，非债） |
| `build-adaptation/subprocess-lazy-tsconfig-path` | 上游 `subprocess-local` 的 tsconfig 路径改成按需调用的小函数：`import.meta.url` 在 happy-dom 里是 `http://localhost/…`，加载期算路径会抛 | 上游把该路径改成惰性计算时删 | —（构建适配，非债） |
| `build-adaptation/rrule-namespace-import` | 上游 client 里 `import rrulePackage from 'rrule'` 跨联邦边界没有 default（`rrule` 的联邦产物只有 ESM 面，真机表现整页白屏），改命名空间导入，`rrulePackage.Weekday` 之类的用法照旧 | 上游改用命名空间导入（或产物提供 default）时删 | —（构建适配，非债） |

## `session-window-read/` —— 会话读路径窗口化

同一件事的两半：查询面先开「读多少」的口子（窗口读），能力层再开「从哪里构造」的口子（`baseSeq`），合起来才是「只读该读的那一段」。两条都全部可选、默认逐字节不变。

| 补丁 | 做什么 | 销账条件 | 关联债 |
| --- | --- | --- | --- |
| `session-window-read/session-window-observation` | 查询面（`session-query` + `api/session-controller`）：给 observation 与 `history` 开**可选**窗口读——`readColdSessionLog` 收范围、`windowLease` 不 prepare / 不进缓存（要投影时改读检查点行，缺行退回全量）、`paginate` 抽出 `paginateRange`、`session/page` 传窗口并在盖不住时显式多查一次；`follow` 的首帧走同一条窗口读（subscribe-before-read 的结构与 `snapshot` + 增量语义不变）；另含惰性 open 与权威地板 | 上游自己给 observation / history 开窗口读口时删 | [`20261201-全量观察契约下的读取与常驻成本`](../../packages/agent-ex/.agents/debts/20261201-全量观察契约下的读取与常驻成本.md) |
| `session-window-read/session-base-seq` | 能力层（`core/session`）：`Session.create` / `fromRestore` / `sessions.prepare` / `validateSessionLog` 收可选 `baseSeq`（默认 0）；`baseSeq > 0` 时区间完全在窗口之前的 replace 折成 append，`baseSeq = 0` 逐字节不变 | 上游自己给 `prepare` / 构造开范围（或 `baseSeq`）时删 | 同 `session-window-observation` |

## `session-payload-memory/` —— 会话 payload 的字符串 / 内存表示

会话日志里字符串怎么持有字节：一条从大 buffer 切出来的字符串会把那个 buffer 一起钉活，长会话因此只增不减。这组把字节还给字符串自己。

| 补丁 | 做什么 | 销账条件 | 关联债 |
| --- | --- | --- | --- |
| `session-payload-memory/session-log-string-flatten` | 持久化（`session-persistence`）的 `snapshotJsonValue` 保留字符串原值会钉住父 buffer；追加时再 `structuredClone` 一次，代价是每次 append 多一遍复制，换的是长会话有界 | 上游自己 flatten 字符串时删 | —（未立债：上游缺陷，已本地绕过） |

## `react-render-writes/` —— React 渲染期同步写 store / 初始化时机 / 无依赖数组的 effect

上游有三处会在 React **渲染期间**同步写 store（`publishRetention`、`ui-model-selection` 的 inject 工厂），或让一条「每次 render 都重跑」的 effect 反复 `setState`；本仓自己的订阅者（如 `DocumentTitle`）因此撞上「渲染中快照变化」，或直接撞上 `Maximum update depth exceeded`。三条都只挪时机 / 补依赖声明，不改写入语义。

`ui-theme` 的字体归一化**不在此列**：读到的值缺字段是「设置服务面没把 schema 默认值补齐」，补在消费方（`normalizeFontFamily` 收 `undefined`）正是把问题挪到来不及的一侧；归口在 `viewOf` / `SettingSchema`（`packages/agent/dsh-setting`）。

| 补丁 | 做什么 | 销账条件 | 关联债 |
| --- | --- | --- | --- |
| `react-render-writes/session-retention-batched` | `api/session-controller` 的 client 里 `publishRetention` 在渲染期被调到，同步写 store 触发 React「Cannot update a component while rendering a different component」→ 写入批处理到微任务 | 上游把该写入改成微任务批处理时删 | —（未立债：上游缺陷，已本地绕过） |
| `react-render-writes/menu-anchor-effect-deps` | `ui-primitives` 的 `Menu`：「把外部 anchor 发布成 `externalAnchor` state」这条 effect 缺依赖数组——每次 render 都重跑并写一次 state，被常驻挂载的位置用到（输入区模型选择、右栏 guide 菜单、命令弹层触发器）就 `Maximum update depth exceeded` → 补 `[open, portal, anchorRef, anchorName]`（**只列这条 effect 真读的外部值**：`setExternalAnchor` 是 setState 不算依赖，`anchorName` 的值只随 `menuId` 变，body 不读 `exiting` / `returnFocus` / `externalAnchor`；紧随其后那条 inert/hidden observer effect 的六值 deps 是**另一条** effect，本来就同形，不是这处的修法）。**报错 label 落在 `[session-controller] subscriber failed:` 是通知器 `notifySubscribers` 的 try/catch 吞了异常，label 不是违规者** | 上游给这条 effect 补 deps（判据：带 `setProperty('anchor-name', anchorName)` 的那条 `useEffect` 收尾出现依赖数组；0.2.3-alpha.3 与上游主干 `2d84a78994` 仍无）或改成回调 ref / setState 函数式更新时删 | —（未立债：上游缺陷，已本地绕过） |
| `react-render-writes/model-selection-deferred-sync` | `ui-model-selection` 的 inject 工厂在渲染期跑，构造里的 `syncInputs()` 同步写 store 触发同一个报错 → 首次同步推到微任务 | 上游把首次同步改成微任务时删 | —（未立债：上游缺陷，已本地绕过） |

## `web-host-seams/` —— 本仓替换上游 web 层与宿主面

本仓的 web 层与宿主装配是自己的（`apps/zephyr-custom`，默认 PTC）：一处摘掉上游那层只剩阻碍的 browser 认证，一处把宿主读工具注册项的私有口放开。

| 补丁 | 做什么 | 销账条件 | 关联债 |
| --- | --- | --- | --- |
| `web-host-seams/remove-browser-auth` | 上游 web 层的 cookie 校验：页面与资源都由本仓自研 web 层（vite dev server）提供，这层校验只剩阻碍，摘掉后所有 `/api/*` 一律 401 | 上游 web 层不再做 cookie 校验时删 | —（本仓自研替代，非债） |
| `web-host-seams/tools-registrations-read` | 宿主面（`core/tools`）：`ToolsService.registrations` 去掉 `private`（形状本来就是 `Pick<ToolRegistry, 'get' \| 'getAll'>`），本仓另立 `tool-registrations.contract.ts` 桥接；不恢复任何已删 API、不改行为 | 上游自己开公开读口（`registrations` 不再是 `private`）时删 | [`20261203-等上游公开注册项读口`](../../packages/agent/.agents/debts/20261203-等上游公开注册项读口.md) |

## `module-exports/` —— 跨联邦 / 类型导出的形状

上游把类型按值再导出，跨联邦边界就变成运行期「没有这个导出」；这组补的是导出的形状，不是行为。

| 补丁 | 做什么 | 销账条件 | 关联债 |
| --- | --- | --- | --- |
| `module-exports/connection-client-rpc-reexport` | `client-connection` 的 `client/rpc.ts` 按值用 `RpcId`，而 `client/api.ts` / `client/index.ts` 又从这里再导出；类型被当值处理时链断（浏览器报 `does not provide an export named 'RpcId'`）→ 补一行再导出，两侧同形 | 上游把该再导出改成 `import type` 的正式面时删 | —（未立债：上游导出链缺陷） |

## `diagnostics/` —— 取证（必有销账条件）

这组只加观测、不改控制流；因为它不修任何东西，每条都必须带一个销账条件——定位到真因就删。

| 补丁 | 做什么 | 销账条件 | 关联债 |
| --- | --- | --- | --- |
| `diagnostics/agent-disposed-stack` | 上游 `agent/disposed` 的 `emitDisposed` 把监听器异常收成一句 message、栈因此丢失；本补丁只把栈附到原来那两行 warn 后面，**不改控制流** | 定位到具体监听器并修好后删 | —（取证用；销账条件即定位到监听器） |

## 分组规则

- **一个目录 = 一件事。** 目录名是「这组解决什么」的主题短语，不是域、不是包、不是层。
- 新增补丁**先决定它属于哪件事**：同一件事的补丁放同一目录，哪怕它们改的是不同包、不同层（如 `session-window-read/` 的查询面与能力层两半）。
- **没有归属就新建目录**，目录名写成一句它解决什么，并在本 README 里为它加一节，同样写一句「这组解决什么」再列表。
- 判据可机械验证：每条补丁单独 `git apply --reverse --check` 通过；按 `vendor/steps.ts` 的顺序链式回放后与工作树逐字节一致——回放只在副本里做（`git worktree add /tmp/x`），**不许**在主工作树上 `git checkout -- .`。
