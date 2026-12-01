# @morlay/better-session

会话的 RDB 持久化、分支数据面与就地编辑编排（宿主半）——替换官方 jsonl 落盘，并给
编辑 / 重试 / 撤回 / 分叉一条统一的编排路径。

## 用法

宿主装配函数在 `./server`：`provideBetterSession()`（RDB 落盘 / storage 接管 / 分支 / 查询 +
一组 wire 端点 `sessionAdmin`）与 `provideSessionBalance()`（用量统计端点，可选）。

配置就是 `SessionPersistenceRdb` 的 config：

- `type: "sqlite"`：`path` 省略时落到 `<dataDir>/sessions/sessions.sqlite`（与官方 jsonl 同一个目录）；`journalMode` 默认 `wal`。
- `type: "postgres"`：`connectionString` + 可选 `schema`（默认 `public`）。**schema 由这一行的配置
  统一决定**，DDL / DML / 迁移账本 / 结构探测都渲染成 `"schema"."表"`，不依赖连接串里的
  `search_path`——所以配了 `schema` 就在这里配，别在连接串上另写一份。
- 库身份：`SESSION_PERSISTENCE_SQLITE_APPLICATION_ID` 是**库身份指纹**（`identityFingerprint("dsh-session") | 0`），
  落在 SQLite 的 `PRAGMA application_id`（写入只收有符号 int32，读回是同一段 32 位的无符号表示，
  比较前两侧归一）。版本对不上、或 `application_id` 是**别的** id 的库被显式拒绝
  （`SESSION_STORAGE_INCOMPATIBLE`）。唯一的例外是本仓更早版本写的旧身份 `0x44534850`（ASCII "DSHP"）：
  那是自己的旧库，打开时就地升级成当前指纹（一次迁移，写在打开事务里，不要求删库）。
  机制与读写面见 `@morlay/zephyr-rdb` 的[库身份](../../zephyr/zephyr-rdb/README.md)一节。

浏览器半在 `./ui`：`provideBetterSessionUi()` 装两件事。

- **消息动作**：注册到 `conversation.chat.node` 的 `user` / `steering` 两个 key（`priority: -1` 覆盖官方
  内置渲染），在消息动作行上挂「编辑」（撤回该消息及其之后的内容并把全部文本块回填输入框）与「重试此回合」
  （只对已闭合轮次开放）**两个**动作。分叉不在这一行：它属于回合末尾（上游 `TurnTailNodeView` 的
  `onBranch`）。三跳的入口**按层选**：派生走**客户端面** `sessions.fork`（拿到子会话 id 的同一拍就把那
  一行植入客户端目录，与上游 `onBranch` 同一条路），重放走原始 remote `session/prompt`（它带 requestId
  去重键），归档走 `uiWorkspace.archiveSession`；`session/create`（空前缀那条罕见分支）仍是 remote。
  **四步的顺序是体验判据**：`派生 -> 回填草稿 -> openSession(子会话) -> 归档源会话` —— 归档落在切之前
  的话，`archiveSession` 会对当前主视图调 `clearMain()`，用户看到的是「父会话消失 -> 空态 -> 子会话出现」。
  成功后焦点切到派生出来的子会话（`openSession`），不整页重载。
  撤回的草稿**先写到子会话的草稿位、再切**（切会话是导航触发点，而 `openSession` 是同步签名、异步生效）：
  子会话已被客户端 retain 时写它的输入面（`conversation.input.for(scope).setDraft`）；还没起来时写它的
  **持久草稿位**——用官方的会话 store（`createConversationStore().create(sessionId).actions.setDraft`，
  键与 `view` / `viewRequest` 都由它自己保住），导航把子会话打开时上游 `shellFor` 按 id 读回。
  派生出来的子会话**不继承源会话的待发输入**（`inbox`）：切点 `turnStartSeq - 1` 就是那条入队事件，
  而领取在上游 `turn/start` 之后，只继承前缀的话子会话会凭空多出一条「待发送」（还会在下一次唤醒时
  真的发给模型）。上游 `fork` 里没有一行 inbox 代码（是副作用，不是设计），但**修它不在上游适配层**
  （`packages/agent/AGENTS.md` ③）——本包派生之后补两跳用户级 wire 把它删掉：`session/projections` 读 id
  → `session/updateQueue { kind: "remove" }` 逐条删（与 QueueDock 的「删除排队消息」同一条路径），
  顺序是 fork → 清 → 重放。理由与债见设计记录「派生不继承待发输入」与 `debts/上游fork不配平inbox`。
- **对话管理页**：`sidebar.panellist` 的 nav 行与 `main` 的 `conversations` key 成对注册——视图 chip
  （会话 / 统计）切换会话视图（搜索 / 分页 / 子代理、时间与归档筛选 / 归档 / 取消归档 / 批量归档 / 导出 /
  导出筛选结果 / 单条与批量删除 / 导入为会话 / 批量导入）与用量统计视图。
  列表、删除（含批量）、导入、导出（含按筛选结果批量导出）与用量走 `sessionAdmin` 组；
  归档、取消归档与批量归档仍委托 `uiWorkspace`（批量归档是页面逐条调用再聚合结果，本包不加第二个归档入口）。
  **页面上只有日常管理与读两类动作**：行上是归档 / 取消归档、导出、删除，标题行是导入与导出筛选结果。
  修复、事件定位、体检、整理数据都是**运维动作**（没有前因，或会先停掉所有 agent），全部留在端点——
  「修某一条」的前提是「知道它坏了」，而日常列表给不出这个前因（见下「运维入口」）。
  - 时间 chip 的窗口是**本地自然日**：近 7 / 30 天 = 今天本地零点往前 6 / 29 天（`rows-query.ts` 的
    `localDayWindowStart`，与宿主统计的本地日同一口径），不是「此刻减 N × 24 小时」的滚动窗口。
  - `sessionAdmin/rows` 的过滤参数：`updatedAfter` / `updatedBefore`（与行的 `updatedAt` 同列）、`origin`
    （`human` / `subagent`，与 `includeSubagents` 同时给时 `origin` 优先）、`archived`（`only` / `unarchived`），
    与 `query` 进同一个 WHERE。返回的 `searchStage` 是**实际**走的搜索段：标题先前缀（对 `lower(f_title)`
    做范围比较 `>= ? AND < ?`（SQLite）/ `like(lower(f_title), 'x%')`（PG），与全文段同一个大小写口径），
    没命中才退全文 `%x%`。前缀段现在用不上索引（SQLite 的计划是整表扫），见
    [标题前缀搜索用不上 idx_sessions_title](./.agents/debts/20261120-标题前缀搜索用不上idx_sessions_title.md)。
  - 批量删除：`sessionAdmin/bulkDelete` 一次请求、逐条结果：`{ items: [{ sessionId, ok, code? }] }`；未归档 /
    运行中 / 不存在各自带域码，整批不回滚。页面上的多选条有两个动作（`data-bulk` 为 `active` 时出现）：
    「批量删除」（`data-action="bulk-remove"`，危险确认）与「批量归档」（`data-action="bulk-archive"` →
    确认弹窗 `data-action="bulk-archive-confirm"`）。批量归档不进本包：页面逐条调 `uiWorkspace` 的归档动作
    （归档的 owner 在 workspace 域，经 storage 接管写穿到会话行的 `f_archived_at`），失败条聚合成一条提示
    （「已归档 N 条会话，M 条失败」+ 失败项的会话与原因），结算后清空选择并重拉。
  - `sessionAdmin/locate`：会话内定位事件。`fromSeq` / `toSeq` 是**闭区间**（省略即整段日志），
    越界（`toSeq` 超过日志最后一条 seq）、两端颠倒、不是非负整数都显式失败
    （`SESSION_QUERY_INVALID_WINDOW`）——不做静默夹取，「看的是哪一段」不该变成猜测。条件全部下推到 SQL：
    文本 `LIKE %text%`（大小写不敏感）、`types` / `role` / `name`、事件时间的闭区间。只回 seq 与行上的维度
    （type / role / name / time）加**命中片段**（优先事件语义文本，坏行退回原文；命中点两侧各 40 字符，
    没有文本条件时截 80 字符），不搬事件体——所以**坏会话照样能定位**（排障先看坏在哪一行，再 `repair`）。
    `total` 是命中总数（不受 `limit` 影响；`limit` 默认 50、上限 200）。**页面上没有入口**（行上的
    「定位」已随运维动作一起下线，见上）：这是端点的排障能力，要定位就直接调端点（见下「运维入口」）。
  - `sessionAdmin/repair`：坏会话的三种修法，逐会话、只碰目标会话，都要求显式调用。可读边界 = 从头逐行读时
    第一条解析不出来或序号断号的行。`drop-tail` 只丢边界之后的尾部（之前的原样保留，head 跟着收，统计按剩下
    的日志重算），**被丢的事件行只删桥接行、事件行留成孤儿**，由 `organize` 的 `collectOrphans` 回收；
    `rewrite` 按同一个边界把可读前缀整段重写（复用写路径的 `replaceSessionLog`：截断 / 重写 / head 复位 /
    seed 收缩同一事务，seed 长度收在日志长度内）；`delete` 走现有删除守卫（已归档、非运行中）。
    守卫：会话不存在 → `SESSION_NOT_FOUND`；两个日志修法在运行中的会话上拒绝（`SESSION_LIVE`；删除那一支
    用删除自己的运行中守卫）。回报 `keptEvents` / `droppedEvents`。**页面上没有入口**（同 `locate`：
    行上的「修复」已下线），要修就直接调端点。
  - `sessionAdmin/organize`：整理——先停掉所有运行中的 Agent，回收孤儿 subagent 会话与孤儿行、重算全部会话的
    统计、刷用量引用标记，最后 VACUUM；回 `{ stoppedAgents, orphanSessions, orphanEvents, rebuiltSessions, vacuumed }`。
    **页面上没有入口**（「整理数据」已下线）：它会停掉所有 agent，属于运维动作。
  - `sessionAdmin/consistency`：体检——三张派生表（事件用量 / 会话用量 / 四项计数）与事件行、桥接行是否对得上，
    **只读、只报、不修**：回 `ok`、扫过的行数（会话 / 事件 / 桥接 / 用量行 / 计数行）与逐条 `issues`
    （`kind` + `subject` + 期望与实际的差）。口径只证明「该有的都在」：统计**大于**重算的是历史消耗（撤回与
    覆盖导入不退统计），不是漂移；小于重算、或行根本不存在才是漏记。修法不在这一处——重算归 `organize`，
    读不出来的会话归 `repair`。**页面上没有入口**（「数据体检」已下线）：报告是运维/排障读的，不是日常管理动作。
  - `sessionAdmin/exportMany` / `sessionAdmin/importMany`：批量导出 / 导入，整批一次请求、结果逐条。
    `exportMany({ sessionIds })` 每条一份 zip（内容仍是上游 format 的 JSONL，文件名 `<sessionId>.zip`），
    不存在的会话带 `SESSION_NOT_FOUND`；`importMany({ zips })` 每条落成新会话，包里没有上游 format artifact
    的带 `SESSION_IMPORT_NO_ARTIFACT`——整批不回滚。页面入口是标题行的「导出筛选结果」
    （`data-action="export-filtered"`：按当前搜索与筛选逐页收全 id，再一次 `exportMany`，逐条落成下载）。
    批量导入的页面入口是同一个文件输入（`multiple`）：选一个文件走单条导入（「导入为会话」，带
    `reading` → `committing` 阶段提示），选多个 zip 一次走 `sessionAdmin/importMany`，好包各落成一条新会话、
    坏包按**选中的文件名**给原因（聚合提示「已导入 N 个会话，M 个失败」）——整批不回滚。
    页面上的导入只有**新建**一条路：端点请求里带 `sessionId` 就是整段覆盖已有会话，那是运维能力，不给界面入口。
  - **运维入口（没有界面）**：`sessionAdmin/{organize,consistency,repair,locate}` 都还在同一组上，运维直接调：
    `organize` / `consistency` 无请求体（`{}`），`locate` 的 `{ request: { sessionId, ...条件 } }`（条件就是上面那几个），
    `repair` 的 `{ request: { sessionId, action } }`（`action` = `drop-tail` / `rewrite` / `delete`）。
    页面上不给按钮：修 / 定位要**知道坏了哪一条**（日常列表给不出这个前因），整理与体检要么停掉所有 agent、要么是排障读物。
  - 失败文案只认码（`failure.ts` 的 `failureText`）：`SESSION_NOT_ARCHIVED` / `SESSION_LIVE` /
    `SESSION_CONCURRENT_WRITER` / `SESSION_NOT_FOUND` / `SESSION_IMPORT_*` 各有专属文案，其余码显示宿主原文。
    并发写者折成「该会话正在别处运行；请先停掉那个实例，再重试这次操作。」，不显示库里的位点细节。

用户消息行的动作行 = **上游 `MessageIconActions`** + 我们的两个按钮，包在
`src/ui/session-editor/user-message-actions.tsx` 里：上游 `UserMessageNodeView` 自己不传 `extraActions`，
但我们覆盖了这条消息的 keyed view（`priority: -1`），所以**我们**是传它的那个人 —— 那个 prop 就是上游给
「独立插件的动作」留的位子（落在 copy 与 branch 之间）。于是 markup / 时钟 / 复制全归上游组件（它自己 import
自己的 CSS 与 `message-chrome`），我们只加两个 `IconButton`。那两个按钮的几何与色阶（28×28 跟内容字号缩放、
6px 内距、15px 图标、hover 时底色与文字色各跳一档）照上游 `.action` 写在 `zephyr-ui` 的
`IconButton.module.css` 里，所以这里**不读上游的 `.module.css`**（那是上游的内部面，它挪位置我们就构建期断）；
对齐的判据是两份 CSS 的**声明逐条相等**（`user-message.view.spec.dom.tsx`），上游改样式我们先红、再跟。
branch / usage 两个位子不跟着抄。

## 出口

| 出口         | 是什么                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------- |
| `.`          | 契约与默认实现（`SessionPersistenceRdb` / `SessionDerivedStateRdb` / `SessionEditorDefault`） |
| `./endpoint` | 两组 remote 契约（`sessionEditor` / `sessionAdmin`）、两端共用的类型、分支原语与配平算法      |
| `./server`   | 宿主面装配函数（`provideBetterSession` / `provideSessionBalance`）与端点实现                  |
| `./ui`       | 浏览器面的装配函数与实现                                                                      |

## 判据

- 契约在 `src/contract`（进程内端口），remote 面在 `src/endpoint`，宿主实现在 `src/{data,admin,editor,storage}/**`、装配在 `src/server`；`src/` 根只有 `index.ts` / `cordis.ts`。
- 与 `@morlay/dsh-session-persistence` 的关系：那个包是**官方 jsonl 的适配**；本包是**替换实现**，
  只借它的 `SessionPersistence` 契约（同一个令牌，二选一），不重复它的行。边界与理由写在
  [RDB 复用边界与 Remote 端点形状](./.agents/designs/20261106-RDB复用边界与Remote端点形状.md)。
- 上游的 `./src/*` 面**能 import 就直接 import**（`message-chrome.ts` / `use-calendar-day.ts` 就是这么用的）；
  跨包 `.module.css` 也过得了构建（实测 `devkit build --filter @morlay/session-rdb` 通过）。所以不再有
  「按上游原样复制一份」的目录：`src/ui/vendor/**` 已删，别再建。
- 验证接缝与守护 spec 见 [怎么验证](./.agents/standards/how-to-verify.md)；
  `pnpm exec vitest run packages/agent-ex/better-session` 与
  `pnpm exec oxlint packages/agent-ex/better-session` 是这两条接缝的入口。
