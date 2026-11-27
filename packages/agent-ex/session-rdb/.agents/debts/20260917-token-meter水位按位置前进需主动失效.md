# token meter 的水位按位置前进：截断内存 log 后要主动失效上游的派生缓存

状态：未销账——我们在自己的截断与导入路径上 duck-type 失效上游的折叠水位与投影单元缓存
位置：`packages/agent-ex/session-rdb/src/data/store/branch/reset.ts`（`resetDerivedState`）、`packages/agent-ex/session-rdb/src/data/store/branch/index.ts`（`resetLiveDerivedState` / `refreshProjectionCache` / `rewindKeepLength`）、`packages/agent-ex/session-rdb/src/admin/import-export/index.ts`、`packages/agent-ex/session-rdb/src/endpoint/balance.ts`

**现象**

上游的派生缓存都按**位置**记、以 `Session` 对象为键：`ctx.tokenMeter` 的折叠水位是 `consumedEvents`（`session.eventAt(seq)` 的下标，`logRevision` 直接取它），`ctx.sessionProjections` 的每份注册各有 `cells: WeakMap<Session, UnitCell>`。整段替换会话的内存 log（覆盖导入 / 整段重写）之后，键还指着同一个对象，缓存不会自己失效。

我们只在自己的接缝上失效，不改上游：`packages/agent-ex/session-rdb/src/data/store/branch/reset.ts` 的 `resetDerivedState` 按 duck-type 读 `sessionProjections.registrations` 与 `tokenMeter.states`，删掉该会话的条目；读不到（服务未挂载，或字段形状变了）就走 `warnOnce`——每个插件实例、每种键只告警一次。入口只有一处：`SessionBranchRdb.resetLiveDerivedState`（覆盖导入与整段重写都调它）。

step 配对在截断处配平，两条规则分居（`packages/agent-ex/session-rdb/src/endpoint/balance.ts`）：导出与导入是整段日志，走 `balanceRewindPrefix(…, { keepOpenTail: true })`——只丢「已不平衡」之后的尾部，合法的未闭合 `step/start` 原样保留（中断运行的正常形状，由上游 resume 补 closers）；`rewindKeepLength` 另算「截断后要保留到哪里」（后面紧跟新 step 时，悬空的 `step/start` 会报错），丢事件时 warn。

截断的保留长度只依赖尾部窗口（`rewindKeepLength`：从边界往回读类型，窗口没覆盖到最近一个 `turn/end` 就翻倍重读），所以**前缀内部既有的破损不自愈**；只有旧格式的持久化坐标才整段读回前缀、走 `balanceRewindPrefix` 前向修剪。

同一族还有第三处位置水位：磁盘上的投影检查点按 head 水位存行，整段替换后要按新 head 重写或截断（`projection-cache.service.ts` 的 `truncateTo`，语义见 [设计 投影检查点与storage接管的两个名字](../designs/20261109-投影检查点与storage接管的两个名字.md)）。那一处走上游 `sessionProjectionCache` 的公开面，不是 duck-type。

**影响**

上游一改这两个私有字段的形状，失效就静默失灵：用户会在「奇怪的时机」看到手动 `/compact` 报 `step/end at seq N has no matching step/start event`，而不是在截断当下。`warnOnce` 是哨兵——先出告警，再出症状。

**触发条件**

动 `packages/agent-ex/session-rdb/src/data/store/branch/` 的复位路径、`packages/agent-ex/session-rdb/src/admin/import-export/index.ts` 的导入路径、或 `packages/agent-ex/session-rdb/src/endpoint/balance.ts` 的配平规则之前必须先看这条；上游同步（`DEEPSEEK_HARNESS_VERSION`，根 `mise.toml`）之后要重跑守护用例。

守护面（`just test packages/agent-ex/session-rdb`）：

- `packages/agent-ex/session-rdb/src/storage/__tests__/projection-cache.spec.ts`：「prunes stale snapshots whose watermark predates the stored log」——检查点水位回退的那一条；
- `packages/agent-ex/session-rdb/src/endpoint/__tests__/balance.spec.ts`：`balanceRewindPrefix` 与 `rewindKeepLength` 的配对规则。

覆盖空洞：**复位本身没有用例**——`resetDerivedState` / `resetLiveDerivedState` 的两条分支（失效成功、读不到就 `warnOnce`）与导入路径调用它的那一刻都没有断言；`src/data/__tests__/` 里没有 meter 用例。改这条路径时按下面三件事自己造判据，别当成已覆盖：同一 meter 实例预热水位后整段替换、服务没挂载时只告警一次、字段形状变了时只告警一次。

**销账条件**

Done when：上游满足任一项，我们侧的 duck-type 与探测告警即删除——① 折叠状态按事件身份（或日志世代、修订号）校验，水位回退或日志被重写时自行失效；② 提供公开的失效面（如 `ctx.tokenMeter.invalidate(session)`、注册表按会话丢弃 cell）。

眼下两条都没达成：`vendor/deepseek-harness/packages/llm/token-meter/src/index.ts` 的水位仍是 `consumedEvents`（`logRevision` 取它），`vendor/deepseek-harness/packages/llm/token-meter/src` 与 `vendor/deepseek-harness/packages/session/session-projection/src` 里 grep `invalidate` 0 命中；注册表只有 release 引用计数，没有按会话丢 cell 的出口。

回退动作：删掉 duck-type 失效调用与探测告警，改用上游公开面；`balanceRewindPrefix` 的配平保留（它守的是日志不变量本身），同步删掉「为 meter 保险」那部分说明。

**不修的理由**

上游不可改（`AGENTS.md` 红线），只能在我们侧规避；规避本身已经带了能力探测与配平自愈，代价是上游改结构时跟一次告警。
