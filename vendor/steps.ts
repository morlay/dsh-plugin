// 上游同步的步骤清单：`patch` 改上游工作树，`prebuild` 生成源码面消费的产物、编译 native addon。
// 用 TS 写就是为了每个阶段、每条步骤旁边写得下「为什么」。
//
// 执行器与步骤类型见 `.agents/skills/zephyr-upstream-sync/scripts/upstream-sync/src/steps.ts`；两阶段的语义与各步骤类型的判据在
// `zephyr-upstream-sync` 技能里。
import type { Step } from "../.agents/skills/zephyr-upstream-sync/scripts/upstream-sync/src/steps.ts";

// 从 sync 的干净基线跑一次（不是每条步骤都幂等）。
export const patch: Step[] = [
  // 上游的非产品面：文档站（依赖我们没装的 vitepress）、仓库脚本、测试快照、基准与 python 工具。
  // 产品面（packages / vendor / native）留下。
  // 用 glob 形态（不存在就删 0 项）：这几样是"确保它不在"，不是"上游挪走即失败"的信号。
  { type: "rm", glob: "website" },
  { type: "rm", glob: "scripts" },
  { type: "rm", glob: "snapshots" },
  { type: "rm", glob: "benchmarks" },
  { type: "rm", glob: "python" },
  // **上游的"交付面"整棵摘掉**：`apps/*`（cli / desktop / desktop-host / web / plugin-market-generator）
  // 与围绕它们的 `bundle/*`（web-app / sdk-* / acp-app / base / headless）、`packages/sdk/*`、
  // `context/harness-dev-context`、`subagent/subagent-{dsh-sdk,codex}`。
  //
  // 理由：本仓的部署面是自己的 `apps/zephyr-custom`（清单在 `src/client`），这些包一个都不被引用；
  // 留着它们要付三份成本——pnpm 解析（`apps/desktop` 会拖 electron）、typert 生成、`tsc` 全树扫描
  // （根 tsconfig 的 `include` 是 `**\/*`）。摘掉后 workspace 从 421 个项目降到 411。
  //
  // 它们是**互相钉住**的一条链（`web-app` → `apps/web`、`sdk/client` → `apps/cli`、
  // `harness-dev-context` → `web-app`、`subagent-codex` → `sdk/protocol`），所以必须整条一起删；
  // 只删其中一段，`pnpm install` 会报"依赖了不在 workspace 的包"。
  { type: "rm", glob: "apps" },
  // `packages/bundle/*` 的**装配清单留下**（`cordis.patch.yml`），包本体照删。
  //
  // 为什么留：这六个 bundle（`base` / `web-app` / `headless` / `sdk-app` / `sdk-minimal` / `acp-app`）
  // 就是上游各 profile 的**默认装配**——`base` 是 `web` / `headless` / `sdk` / `acp` 共享的第一层
  // （model adapters、tools、persistence、sandbox / approval policy、settings、credentials、telemetry）。
  // `devkit audit` 的上游装配差集拿它当基准，回答「上游装了、我们漏了哪些行」；没有它，基准只剩
  // `experimental` 那些次要 bundle，主战场缺席（`docs/architecture.md:23` 是这段事实的出处）。
  //
  // 只留这一份 yml 的代价是零：它不是 workspace 成员（没有 `package.json`）、不参与 typert 生成与
  // `tsc` 全树扫描；删掉的东西正是会拖 install / 生成 / 扫描的那些（清单、源码、测试、locale、presets）。
  // 删清单这一步不能省：`packages/*/*` 是 workspace 的通配，留着 `package.json` 就要求它们对
  // `apps/*` / `packages/sdk/*` 的依赖能解析——那是一条已被整条摘掉的链（见上）。
  { type: "rm", glob: "packages/bundle/*/package.json" },
  { type: "rm", glob: "packages/bundle/*/src" },
  { type: "rm", glob: "packages/bundle/*/tests" },
  { type: "rm", glob: "packages/bundle/*/locale" },
  { type: "rm", glob: "packages/bundle/*/presets" },
  { type: "rm", glob: "packages/bundle/*/tsconfig.json" },
  { type: "rm", glob: "packages/bundle/*/README*.md" },
  { type: "rm", glob: "packages/bundle/*/README*.yaml" },
  { type: "rm", glob: "packages/bundle/README*.md" },
  { type: "rm", glob: "packages/bundle/README*.yaml" },
  { type: "rm", glob: "packages/sdk" },
  { type: "rm", glob: "packages/context/harness-dev-context" },
  { type: "rm", glob: "packages/subagent/subagent-dsh-sdk" },
  { type: "rm", glob: "packages/subagent/subagent-codex" },
  // 扫码登录 / 私有登录链接 / 配对：它把功能绑在 web-app 提供的 `webApp` 服务上
  // （`inject: ['connection', …, 'webApp']`，且 `ctx.webApp.getAdvertisedUrl()` 是二维码的地址来源），
  // 而 `packages/bundle/web-app` 已整包摘掉（只留装配清单 yml，见上）——本仓的 web 层是自己的 `apps/zephyr-custom`，
  // 没有、也不需要这个 bundle 提供 `webApp`，该插件在本仓永远无法激活。
  // 整包删掉，同时断开它 0.2.3 新增的对已删 `@deepseek-ai/dsh-web-app` 的 workspace 依赖
  // （只删依赖声明会留下一个激活不了的空壳包）。上游 test-support/client-runtime 的装配清单里
  // 只把它写成字符串映射，不 import，本仓也不跑上游 `tests/`。
  { type: "rm", glob: "packages/client/remote-connection" },
  // **上游各包清单的 `devDependencies` 一律不留**：结构化地删 JSON 字段，不做正则切文本（上游清单的空格
  // 写法并不统一，少一个逗号就是整棵树解析失败）。
  //
  // 为什么删：`pnpm-workspace.yaml` 把上游包纳进 workspace，它们自带的 devDeps 就会参与 install——循环 /
  // peer 警告的主要来源；而我们**从不跑上游的 lint / test**（`just lint` / `just test` 都带
  // `--filter='!./vendor/**'`，见 AGENTS.md 的上游只读红线），那些工具对我们没有用途。用户已批准：同步时
  // 一并删掉上游的 devDeps，不影响我们的使用。
  //
  // 删之前先**认领**：上游把 client 半的运行期依赖（`clsx`、`shiki`、`katex` 这类浏览器依赖）写在
  // `devDependencies` 里，由它自己的打包内联；本仓库这条链是运行期现场打包、真会 import 它们——所以源码
  // import 到的条目先并进 `dependencies`，再整段删。`peerDependencies` / `optionalDependencies` / `scripts`
  // 一个字不动（前两个是运行期契约）。
  //
  // glob 覆盖**全部** `package.json`（alpha.3 实测 415 份，alpha.2 是 409）：上游根与 `native/system` 这两份不在 `packages/*/*`
  // 之下，漏掉它们就漏掉两个会参与 install 的成员清单。幂等：字段不存在即跳过，不写盘、不重排缩进。
  { type: "json", glob: "**/package.json", drop: ["devDependencies"] },
  // 写端双协议：让 typert 的 `Remote`/`RemoteScope` 与 cordis 的 `Inject` 同时接受 TC39 与 legacy
  // 两种调用约定（类型面也一样）——本仓库根 tsconfig 开着 `experimentalDecorators`。
  { type: "git", patch: "build-adaptation/decorator-dual-protocol.patch" },
  // **源码面的转译器只由部署侧注入**（`DSH_SOURCE_LOADER`，本仓库是 `@morlay/dsh-oxc-node`）。上游会自己找
  // `tsx/esm` 的地方有两处，分别落在两个补丁里（一个文件一个补丁，避免同一文件被两份补丁各改一段）：
  // - subprocess 的 runner launch → 并在下面的 `subprocess-lazy-tsconfig-path.patch`（它本来就改那个文件）；
  // - PTC 的 `node-script` 子进程 → 本补丁（它还会清空环境变量、只留 `--experimental-vm-modules`，于是
  //   子进程落到 Node 内建 strip-only 模式，撞上 vendor 的 `.ts` 参数属性）。
  // 两处都是「缺 `DSH_SOURCE_LOADER` 就抛出说清楚的错」，不再回落到 `tsx`。
  // 本补丁还带一段**桌面部署**接缝：`DSH_PTC_ELECTRON_RUN_AS_NODE=1` 时把 `ELECTRON_RUN_AS_NODE` 透给 PTC
  // 子进程。桌面形态的 `launch.executable` 是 Electron 本体（`process.execPath`），不带这个变量子进程按
  // **应用**启动、不按 Node，loader 参数根本不生效（表现：进程活着、协议不说话、20s 超时）。
  { type: "git", patch: "build-adaptation/source-loader.patch" },
  // 上游另有 5 个包在清单里声明 `tsx`（源码面运行时当 loader 用）。这里**不删那几行**：这些清单还会被
  // 下面的 `exports` 步骤整份改写，逐份正则删行必然踩到 JSON 的逗号（实测三种写法各坏一次），补丁里又只会混进
  // `exports` 的噪音。上面那条补丁已经去掉了两处 `tsx/esm` 回落——运行期不会再走到它，多装一个包不影响功能。
  // 销账条件：上游自己把 `tsx` 从清单里删掉（或 `exports` 步骤能按依赖名单删项）时，这段注释一起删。
  // `rrule` 的联邦产物是它的 **ESM 面**（`module` 字段 → `dist/esm/index.js`），而 ESM 入口没有 default，
  // 上游那句 `import rrulePackage from 'rrule'` 跨联邦边界就是
  // `does not provide an export named 'default'`（真机表现：整页白屏，console 里只有 vite 的两行）。
  // 产物不替消费方造 default（那会掩盖真实的导出缺失），改消费方按 ESM 的具名面写：
  // 命名空间导入，`rrulePackage.Weekday` 之类的用法照旧。
  { type: "git", patch: "build-adaptation/rrule-namespace-import.patch" },
  // `SOURCE_TSCONFIG_PATH` 惰性求值。上游在**模块顶层**用 `fileURLToPath(new URL(…, import.meta.url))`
  // 算 tsconfig 路径；`import.meta.url` 在 vitest 的 happy-dom 环境里是 `http://localhost/…`，
  // 于是任何 import 到 `subprocess-local` 的模块（含 `dsh-sandbox` 的装配行）都会抛
  // `The URL must be of scheme file`——前后端同 spec 的装配测试因此做不了。
  // 改成一个按需调用的小函数后，加载不再依赖 `import.meta.url` 的协议。
  { type: "git", patch: "build-adaptation/subprocess-lazy-tsconfig-path.patch" },
  // 同一处报错的**取证**补丁：`emitDisposed` 把监听器的异常收成一句 message，栈因此丢失——
  // 而 `agent/disposed` 的监听器不止 subagent 一个（上面那条判空打完后报错仍在，说明另有其人）。
  // 这里只把栈附到原来那两行 warn 后面，不改控制流。销账条件：定位到具体监听器并修好后删掉。
  { type: "git", patch: "diagnostics/agent-disposed-stack.patch" },
  // 认证移除：页面与资源都由自研 web 层（vite dev server）提供，这层 cookie 校验只剩阻碍——摘掉它
  // 之后所有 `/api/*` 一律 401（见 `remove-browser-auth.patch` 的说明）。
  { type: "git", patch: "web-host-seams/remove-browser-auth.patch" },
  // 渲染期写入：`ui-model-selection` 的目录由 inject 工厂构造，而 renderer 会在**渲染期间**跑那个工厂；
  // 构造里那次 `syncInputs()` 写 store 会触发 React 的
  // "Cannot update a component while rendering a different component"（`DocumentTitle` 订阅了 store）。
  // 把首次同步推到微任务。
  { type: "git", patch: "react-render-writes/model-selection-deferred-sync.patch" },
  // 渲染窗口内的 store 写入：`publishRetention` 会在渲染期被调到（`ui-model-selection` 的 inject 工厂在
  // 渲染期 materialize 会话 scope → retain），同步写 sessions store 会让 React 的 `useSyncExternalStore`
  // 在渲染期间发现快照变化并报「Cannot update a component while rendering a different component」。
  // 写入批处理到微任务（结构性更新走微任务本来就是这一层的纪律）。
  { type: "git", patch: "react-render-writes/session-retention-batched.patch" },
  // **无依赖数组的 effect**：`ui-primitives` 的 `Menu` 里那条「把外部 anchor 发布成 state」的 effect 会 setState
  // 却没有依赖数组——每次 render 都重跑并写一次 state，常驻挂载的位置（输入区的模型选择、右栏 guide 菜单、
  // 命令弹层触发器）一上屏就报 `Maximum update depth exceeded`（React 原文：a component calls setState inside
  // useEffect, but useEffect either doesn't have a dependency array）。补上 effect 里读到的**全部**四个外部值：
  // `open` / `portal` / `anchorRef` / `anchorName`（`setExternalAnchor` 是 setState，稳定，不列）。
  // `anchorName` 每 render 重算模板字符串，但值只随 `menuId` 变——`menuId` 稳定时值稳定，deps 不会每 render 变。
  // **只列这四个**：这条 effect 的 body 不读 `exiting` / `returnFocus` / `externalAnchor`，列进来只会多跑
  // （`returnFocus` 上游多处写成内联箭头，身份每次 render 都变），也补不到「open 期间 anchor 换元素」——
  // 那件事要回调 ref 才解决，deps 做不到。
  // **别把紧随其后的那条 inert/hidden observer effect 当成这处的修法**：它的
  // `[open, portal, exiting, anchorRef, externalAnchor, returnFocus]` 是另一条 effect 的（我们本来就同形，
  // 就在本 effect 之后），它才读 `exiting` / `returnFocus`。
  // 报错 label 会落在 `[session-controller] subscriber failed:` 上，那是上游通知器 `notifySubscribers` 的
  // try/catch 吞掉了异常——label 是通知器的名字，不是违规者。
  // 上游现状（核对于 vendored 的 0.2.3-alpha.3 与上游主干 `2d84a78994`）：这处**仍未修**——`Menu.tsx` 里带
  // `setProperty('anchor-name', anchorName)` 的那条 `useEffect` 收尾还是 `})`。
  // 销账条件：上游给这条 effect 补 deps（或改成回调 ref / setState 函数式更新）后删本补丁；判据只有一条：
  // 带 `setProperty('anchor-name', anchorName)` 的那条 `useEffect` 收尾出现依赖数组。
  { type: "git", patch: "react-render-writes/menu-anchor-effect-deps.patch" },
  // 日志字符串钉住父 buffer：`snapshotJsonValue` 复制结构但保留字符串原值——一条从大 buffer 里切出来的
  // 字符串（截断的工具结果、拼接的流、切过的 prompt）会让那个 buffer 活到日志被回收为止，长会话因此只增不减。
  // 追加时再 `structuredClone` 一次，让字符串自己拥有字节、父 buffer 随即可回收；代价是每次 append 多一遍复制，
  // 换的是长会话有界。
  { type: "git", patch: "session-payload-memory/session-log-string-flatten.patch" },
  // `connection/src/client/rpc.ts` 按值用到 `RpcId`，而 `client/api.ts` / `client/index.ts` 又把它**从这里**
  // 再导出（类型面）。类型被当值处理时（我们这边 `verbatimModuleSyntax: false`）这条链断在 `client/rpc.ts`：
  // `api/remotes` 的 client 面 `export type { …, RpcId, … } from '@deepseek-ai/dsh-client-connection/client'`
  // 会求值成运行导入，浏览器报 `does not provide an export named 'RpcId'`。补一行再导出，两侧同形。
  { type: "git", patch: "module-exports/connection-client-rpc-reexport.patch" },
  // **注册项读口**：上游 alpha.3 把「工具执行器」改成「根注册表」后删掉了 `definitions()` / `schemas()`，
  // 而 `ctx.tools.getAll(scope)` 读的是**根注册表**的条目——PTC 根只有 `run_code` 一条，上游原话「`ctx.tools`
  // 上没有任何 API 能列出 PTC 根注册表的绑定」。本部署默认就是 PTC（`apps/zephyr-custom` 装 `providePtc()`），
  // 模式白名单/黑名单要靠注册项收窄程序绑定，读不到就是**静默失效**。
  // 本补丁**只改可见性**：`ToolsService.registrations` 去掉一个 `private`（`readonly`、初始化器、唯一使用点
  // 一字未动），形状本来就是 `Pick<ToolRegistry,'get'|'getAll'>`。不恢复任何已删 API
  // （`definitions()` / `schemas()` / `resolve()` / `executable()` 一律不加回），不改任何行为。
  // 我们这侧不往 `ToolRegistry` 投影契约上加成员，另立独立 `@Injectable` 契约桥接（见 `packages/agent/dsh-agent`
  // 的 `tool-registrations.contract.ts`）。
  // 销账条件：上游自己开公开读口（`registrations` 不再是 `private`）时删本补丁与那条契约；
  // 判据是 `vendor/deepseek-harness/packages/core/tools/src/index.ts` 里 `registrations` 的可见性。
  { type: "git", patch: "web-host-seams/tools-registrations-read.patch" },
  // 分页观察的窗口读：`sessionObservation` 加一个**可选**的 `window`（不传即整段，与今天逐字节一致），
  // 让"看最近一页"（含首屏）不必把整段日志读进内存。这几处改动是同一条链路上的分工：
  // · `session-query` 的 `readColdSessionLog` 接受 `{fromSeq, toSeq}`（窗口停在中途时不补合成 closer——
  //   那时末条不是日志末条，判不了最后一轮是否闭合），`SessionObservationReader` 有 window 时走
  //   `windowLease`：不 prepare Session、不进缓存、不折投影（同一 revision 下不同窗口本是不同切面）；
  // · `session-controller` 的 `paginate` 抽出 `paginateRange(eventAt + {fromSeq,toSeq})`（数组版成为它的
  //   包装，零破坏），`history()` 在窗口观察上按 seq 区间翻页、`hasMore` 只回答"窗口里还有更早的吗"；
  // · `usingObservation` 透传 `window` 与 `projectionMode`——没传的调用（`agent.resume` / `subagent` /
  //   `commands`）走的还是原来那条路；「这一页该配多大的窗口」抽成 `HistoryController.readWindow`，
  //   `session/page` 与 `follow`（首帧）共用同一套算法（锚点、子代理例外、`EVENTS_PER_MESSAGE`）；
  // · `session/page`（`HistoryController.events`）**真的传窗口**：`toSeq = beforeSeq`，
  //   `fromSeq = max(0, end - maxMessages × EVENTS_PER_MESSAGE)`，`end` 依次取 `beforeSeq`、`throughSeq + 1`、
  //   `headSeq + 1`（存储末端，见下）；三者都没有才整段读。`EVENTS_PER_MESSAGE = 10` 是"事件/消息比"的
  //   经验上界（实测均值 7.07 / P90 11 / P99 17 / max 39），可调：给小只多一次回退，给大只多读几行；
  //   子代理地址仍走全量（它的准入要 `projections` 里的描述符）；
  // · **首屏锚点**：`stat()` 的 `eventCount`（该字段上游早已可选，我们这侧的 RDB 实现用会话行的
  //   `f_head_sequence + 1` 填，不必 count 事件行）。`windowLease` 的 `cursor` 随之改成**日志 head**，
  //   于是窗口读与全量读报同一个切面末端（翻页逐字段可比）；`eventCount` 缺省时观察面直接退回整段读
  //   ——老实现 / 别的后端不填也不出错，只是多读。
  // · **`follow`（前端首屏）走同一条线**：`follow` 的首帧本来就**是一页历史**（`records` + `cursor` +
  //   `hasMore` + `projections`），这次 read 换成窗口读，正落在上游划的那条线上。依据是上游提交
  //   `2f2caf88b3 feat(session): split history, state and web controllers`（2026-10-25）的说明原文：
  //   **Subscribe-before-read** removes the **tail repair**, `events` and `page` expose the **cursor-bearing
  //   history read**, `observeEvent` keeps a pure event subscription, and `follow` stays passive unless
  //   `activate` is requested。据此三件事：
  //   ① `follow` 存在的理由就是消除 `read-then-subscribe` 那段空档的 tail repair——它是 subscribe-before-read
  //   的**组合**。所以本补丁**不动**这个结构：listener 先建、`setCursor(opening.cursor)` 去重、不引入 tail repair；
  //   ② `events` / `page` 是上游**有意拆出来**的「带 cursor 的历史读」，把这次 read 换成窗口读是在它划的线上走，
  //   不是绕过它；窗口盖不住这一页时（`clipped`）`follow` 与 `session/page` 一样做一次**显式第二遍**全量读；
  //   ③ 只换「read 读多少」，不换协议：`snapshot` + 增量的形状、RPC、前端一个字不动。
  //   **别再想「前端改用 `events` + `observeEvent`」**：0.2.3 之前客户端首页用的就是 unary `session/events`，
  //   0.2.3 才改成 `session/follow`（用户确认过的上游历史）——上游试过又退回来了，原因正是 `SessionEventFrame`
  //   的 `ready` 不带 cursor、`observeEvent` 没有「从某个 cursor 回补」的能力，快照与增量的原子衔接只有
  //   `follow` 能给。
  // · **窗口的投影基线（`projectionMode: 'cache'`）**：窗口租约没有可折叠的 Session（不 prepare、不进缓存），
  //   要投影只能回检查点行：`sessionProjectionCache.cachedSnapshot(header)`——零 I/O、按 header 匹配生命周期身份、
  //   不需要 Session。于是「窗口 history」与「投影快照」解耦：history 读窗口，投影读缓存行。
  //   **缺行（`undefined`）退回 `all`**：整段读、慢但正确（判据钉在用例里）。首帧的 `projections.asOfSeq`
  //   因此可能比全量路径低（缓存行是别人算过的水位），但值逐个相等、永远不是错的，客户端本来就让实时流覆盖它。
  //   我们这侧 `session-rdb` 的观测缓存是这条窗口路的同形实现，`'cache'` 也在那里接上（缺行同样退回整段）。
  // **文件归属**：`packages/session-query/session-query/src/observation.ts` 归本补丁（它在这里先登记）；
  // `session-base-seq.patch` 只带 `core/session` 的 index / types / validation 三个文件，**不自带**该文件——
  // 两条补丁共改一个文件会让后一条无法独立回退（同步时再撞一次）。
  // · **盖不住就回退**：`historyPage` 把"扫描停到窗口下界"（`cut === fromSeq > 0`，即 `hasMore=false`）
  //   报成 `clipped`，`events()` 随即做一次**显式第二遍**全量读重算——不放大窗口重试（放大多少都是猜，
  //   正确性优先，且回退本身就是"窗口选小了"的信号）。
  // · **地板口径**：`window` 多一个可选 `floor: "estimate" | "segment"`（默认 `estimate`）。分页（`history` /
  //   `session/page`）用 `estimate`——段界外还有更早的 append 事件可翻，窗口不能被段边界截断，页不够就按
  //   `clipped` 多查一次全量；上下文装配类读要 `segment`，由后端把起点抬到段边界（段以下没有可读行）。
  //   `windowLease` 只在 `segment` 时置**可选** `windowFloorAuthoritative`（不是形状变更，同 `windowFromSeq`），
  //   `historyPage` 见 true 才不判 `clipped`——分页那条路永远不带它，`hasMore` 按真实情况算。
  //   **窗口的下限要靠 `handle.read(from, to)` 真的按区间读**：上游 `readColdSessionLog` 传的 range 现在
  //   直达存储的 WHERE，不再"读整段再 slice"；我们这侧 `open("read")` 也不再预读整段（cursor 取会话行的
  //   head），坏日志的报错时机因此从 open 挪到第一次整段 `read()` —— 这是**契约面行为变更**，理由：
  //   窗口读不该为整段校验付钱（实测 `session/page` 696 ms → 41–84 ms 档）。
  // 不改 `core/session`，`SessionObservation.events` 形状不变，只多一个可选 `windowFromSeq`；
  // `assistantOutput` 与事件订阅仍走整段（它们要的是整段语义，不是一页）。销账条件：上游自己给
  // observation/history 开窗口读口时删本补丁。
  { type: "git", patch: "session-window-read/session-window-observation.patch" },
  // **会话窗口构造（`baseSeq`）**：压缩过的会话只需从压缩点之后构造 `Session`，不必为 log-only 的旧事件
  // 付一次 seed 校验 + surface 折叠。全部**可选**、默认 0，不传时行为逐字节不变：
  // · `validateSeedEvent` 的期望 seq 变成 `baseSeq + index`（错误信息同步；0 时与原句一字不差），
  //   `acceptSeedEvents` / `validateInheritedCut` / `needsInheritedSeedMarker` / `checkSessionLog` 透传；
  // · `checkSessionLog` 的 `SurfaceManager` 起点是 `SessionLogOffset(baseSeq)`（`SurfaceManager` 上游本来就
  //   按 `seq - baseSeq` 索引日志，缺的只是会话层把它当 0 写死）；
  // · `Session` 记住 `baseSeq`：`seq` 是 `baseSeq + log.length`、`eventAt` / `snapshotEvents` 按绝对 seq
  //   取下标、批量与单条 append 的 seq 都从这里起算；派生消息缓存的 `log[seq]` 随之平移；
  // · `Session.create` / `fromRestore` / 私有 constructor 与 `SessionStore.prepare` 加可选 `baseSeq` 并透传，
  //   `CreateSessionOptions` / `RestoredSessionOptions`（即 `PrepareSessionOptions` 两臂）各加可选字段。
  // **顺序**：它改的 `index.ts` 与 `observation.ts` 分别被 `session-log-string-flatten` 与
  // `session-window-observation` 改过，所以登记在两者之后（补丁的上下文带前者的改动）。
  // 窗口读**还没**接上它：`session-query` 的 `windowLease` 里有 TODO——等本仓 `session-rdb` 的段表读面开了，
  // 有压缩段时传 `end_seq + 1` 造窗口 Session（投影侧 `restore`/`hydrate` 本来就支持 `baseSeq > 0`，但要求每个
  // registration 的 checkpoint row 可用，否则按「re-read from seq 0」抛错）。销账条件：上游自己给 `prepare` 开
  // 范围（或 `baseSeq`）时删本补丁。
  { type: "git", patch: "session-window-read/session-base-seq.patch" },
  {
    type: "exports",
    // 生成物出口：目标是 `prebuild` 阶段写出的 `.ts`（不是 `lib/*.js`），所以按出口名显式改指。
    generated: {
      "./typert": "./lib/typert.host.ts",
      "./client/typert": "./lib/typert.client.ts",
      "./remote": "./lib/typert.remote-client.ts",
    },
    // 出口名 ≠ 源文件名：这些出口的目标按包显式指定（`lib→src` 同构规则推不出来）。typert 分析
    // 要求每个 export 解析到**存在的**源文件，未映射的出口会让生成失败。
    explicit: {
      // **alpha.3 起包根不再是 client 面**：`ui-slots` / `ui-primitives` / `ui-dockkit` 的包根搬到
      // `src/index.js`（一个只导出空 `apply` 的宿主桩，供 source-launched Host 的 Loader 按包根加载
      // 那个 `immediately` 的 client row），React 面全部移到 `./client` → `src/client/index.ts`。
      // 上游这两个出口的 `types` 仍指 client 的声明（`lib/types/client/index.d.ts`），但**运行期**包根
      // 就是那个桩——上游自己的 1198 处 import 全走 `/client`，0 处走包根。
      // 源文件是 `.js`（上游故意不写 `.ts`，见那三个文件头），同构规则只探 `.ts`/`.tsx`，所以按包显式指。
      "@deepseek-ai/dsh-client-ui-slots": { ".": "./src/index.js" },
      "@deepseek-ai/dsh-client-ui-primitives": { ".": "./src/index.js" },
      "@deepseek-ai/dsh-client-ui-dockkit": { ".": "./src/index.js" },
      "@deepseek-ai/dsh-app-boot": {
        "./worker/profile-resolution-bootstrap": "./src/profile-resolution/worker-bootstrap.ts",
      },
      "@deepseek-ai/dsh-client-ui-theme": {
        "./brand-font.css": "./src/styles/brand-font.css",
      },
      "@deepseek-ai/dsh-host-directory-picker-native": {
        "./worker": "./src/win32-dialog-worker.ts",
      },
      "@deepseek-ai/dsh-subprocess-local": { "./runner": "./src/bin.ts" },
    },
  },
  // 删上游全部 tsconfig：口径唯一——按文件就近找 tsconfig 的工具只会读到根上那一份，也不会撞上未开
  // `experimentalDecorators` 的上游口径。typert 的生成走本仓库自己的 AST 生成器，不读它们，所以能在
  // patch 阶段就删干净（`prebuild` 只写产物、不再改上游的配置面）。
  { type: "rm", glob: "**/tsconfig*.json" },
  // **翻历史的页预算 500 → 50**（UI 侧 `HISTORY_PAGE_OPTIONS`）。实测同一个 1.3 万事件的会话：
  // 500 条/页的单页响应 7.42 MiB、宿主读一页分配约 220 MB，连续翻页把 V8 堆顶到 1 GiB 以上
  // （活动监视器 footprint 1.3–1.6 G）；50 条/页响应 1.07 MiB、分配约 32 MB，且不再把 SQLite
  // 页缓存（`cache_size` 64 MB）灌满——那 49 MiB 常驻是 GC 收不掉的。
  //
  // 必须同时改 `JUMP_PAGE_MESSAGES`（200 → 50）：`turnWindow.minMessages` 要 ≤ `maxMessages`
  // （`history.ts` 的 `validateHistoryWindow`），只改前者会让 turn 跳转直接 `gateway/bad-request`。
  // 上游 `tests/` 里仍有断言 500 的用例：本仓门禁不跑上游测试（根 AGENTS.md 的上游只读红线）。
  {
    type: "text",
    file: "packages/api/session-controller/src/client/sessions/session.ts",
    pattern: "maxMessages: 500",
    to: "maxMessages: 50",
  },
  {
    type: "text",
    file: "packages/api/session-controller/src/client/sessions/session.ts",
    pattern: "JUMP_PAGE_MESSAGES = 200",
    to: "JUMP_PAGE_MESSAGES = 50",
  },
];

// 前置是 sync + patch 的干净基线（上游 tsconfig 已在 patch 末尾删掉；typert 用自建的 AST 生成器）。
export const prebuild: Step[] = [
  // **上游包清单**：几条判据的事实来源（哪些上游包有 `./remote` 面 = 有 typert 产物）。
  // 落 `vendor/` 下：与 typert 产物同批、同生共死（重新 sync 就重生成）；lint 只读这份小文件，
  // 不在 lint 期递归扫 `vendor/**`（几千目录，慢且不稳）。
  //
  // `exclude` 写在这里而不是单独文件：它是**这份清单的生成参数**，就近放在那条步骤上。
  {
    type: "package-exports",
    file: "package-exports.json",
    // **装配面 = 这份列表叠起来的结果。** 这是「加载哪些 bundle」的唯一入口：
    // 加一个功能包或试验包就是往这里加一行（读它的 `dsh.bundle.patch`）。
    //
    // 前两个是**核心 bundle**：它们的 `package.json` 在 `patch` 阶段被删了（依赖链 `apps/*` /
    // `packages/sdk/*` 已整条摘除，留着会让 `pnpm install` 报「依赖了不在 workspace 的包」），
    // 所以按短名映射到 `packages/bundle/<短名>/cordis.patch.yml`。
    //
    // `dsh-timeline` 是**功能 bundle**：它在上游 `experimental/timeline/` 下，有自己的
    // `dsh.bundle.patch`——试验性包就是这样加进来的。
    bundles: [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-web-app",
      "@deepseek-ai/dsh-timeline",
    ],
    // **我们明确不做的产品面**：这些功能本部署没有，装它们只会拉起没人读的行。
    // 每条都写清是哪个产品面——判据要能回答「我们到底缺不缺」，不是「谁没 import」。
    exclude: {
      "@deepseek-ai/dsh-cli-account": "本部署不做 DeepSeek 账号体系",
      "@deepseek-ai/dsh-host-authentication-token": "本部署不做 DeepSeek 账号体系",
      "@deepseek-ai/dsh-llm-deepseek-account": "本部署不做 DeepSeek 账号体系",
      "@deepseek-ai/dsh-mcp-account": "本部署不做 DeepSeek 账号体系",
      "@deepseek-ai/dsh-web-deepseek-api": "本部署不做 DeepSeek 账号体系",
      "@deepseek-ai/dsh-client-ui-account-notifications": "本部署不做 DeepSeek 账号体系",
      "@deepseek-ai/dsh-client-ui-settings-account": "本部署不做 DeepSeek 账号体系",
      "@deepseek-ai/dsh-creation-recommendations": "不做插件市场与推荐",
      "@deepseek-ai/dsh-command-goal": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-goal-round-driver": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-tool-goal": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-workflow-ptc": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-client-ui-goal": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-client-ui-plan": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-client-ui-schedule": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-session-log-deepseek": "不做消息反馈与 telemetry 上报",
      "@deepseek-ai/dsh-session-log-export": "不做消息反馈与 telemetry 上报",
      "@deepseek-ai/dsh-session-telemetry-otel": "不做消息反馈与 telemetry 上报",
      "@deepseek-ai/dsh-client-ui-message-feedback": "不做消息反馈与 telemetry 上报",
      "@deepseek-ai/dsh-client-script-realm-iframe": "不做运行时换代码（脚本沙箱 / 自修改）",
      // ── 装配面里有、但本部署不做 ──
      "@deepseek-ai/dsh-deepseek-account": "本部署不做 DeepSeek 账号体系",
      "@deepseek-ai/dsh-client-ui-connector-account": "本部署不做 DeepSeek 账号体系",
      "@deepseek-ai/dsh-client-ui-plugin-manager": "不做插件市场与推荐",
      "@deepseek-ai/dsh-host-plugin-inventory": "不做插件市场与推荐",
      "@deepseek-ai/dsh-plugin-recommendations": "不做插件市场与推荐",
      "@deepseek-ai/dsh-client-ui-plugin-recommendations": "不做插件市场与推荐",
      "@deepseek-ai/dsh-goal": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-schedule": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-tool-workflow": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-plan-mode": "不装 Goal / Schedule / Plan / Workflow 四条编排链",
      "@deepseek-ai/dsh-command-feedback": "不做消息反馈与 telemetry 上报",
      "@deepseek-ai/dsh-message-feedback": "不做消息反馈与 telemetry 上报",
      "@deepseek-ai/dsh-office-kit": "不生成 docx / pptx 一类办公文档",
      "@deepseek-ai/dsh-cordis-host-runner": "不做运行时换代码（脚本沙箱 / 自修改）",
      "@deepseek-ai/dsh-mcp-manager": "不做运行时换代码（脚本沙箱 / 自修改）",
      "@deepseek-ai/dsh-client-script-realm": "不做运行时换代码（脚本沙箱 / 自修改）",
      "@deepseek-ai/dsh-client-ui-dockkit": "纯 UI 布局库（零 cordis）：本仓用自己的槽位与布局面",
      // ── 我们不做、且上游界面也没有的（原 settings 页）──
      "@deepseek-ai/dsh-client-ui-settings-agent-loop": "agent-loop 并行上限设置页：本仓设置项走 dsh-setting 的 schema 注册表，页面未实现",
      "@deepseek-ai/dsh-client-ui-settings-session-log": "Session-log 上传设置页：同上，页面未实现",
      "@deepseek-ai/dsh-client-ui-settings-shell": "shell 超时与每流输出上限设置页：同上，页面未实现",
      "@deepseek-ai/dsh-client-ui-settings-subagent": "subagent 递归深度与并行容量设置页：同上，页面未实现",
      "@deepseek-ai/dsh-client-ui-settings-web-search": "web search / fetch provider 菜单设置页：同上，页面未实现",
      "@deepseek-ai/dsh-client-ui-agent-preset": "preset 的三个界面（默认值 / 本节 seat / 组合编辑器）：本仓未实现",
      "@deepseek-ai/dsh-deliverable-file-references": "文件链接与交付物的 model guidance：本仓的对应引导在 dsh-conversation 的提示词装配里",
      "@deepseek-ai/dsh-host-directory-picker-auto": "启动时自适应选 native/browse 后端的衔接包：本仓用 dsh-workspace 的 directoryPicker 组直接承载上游面",
      "@deepseek-ai/dsh-upstream-skills": "CLI 应用插件的技能注册宿主：本部署不做 CLI 插件生态",
      "@deepseek-ai/dsh-client-ui-creation-recommendations": "不做插件市场与推荐",
      "@deepseek-ai/dsh-plugin-package-inventory-deepseek": "不做插件市场与推荐",
      "@deepseek-ai/dsh-skill-office": "不生成 docx / pptx 一类办公文档",
      "@deepseek-ai/dsh-cordis-client-runner": "不做运行时换代码（脚本沙箱 / 自修改）",
      "@deepseek-ai/dsh-typert-loader": "不做运行时换代码（脚本沙箱 / 自修改）",
      // ── 被本仓能力替代、且不装配的（试验性上游功能）──
      "@deepseek-ai/dsh-tool-todo": "todo_write 工具：本仓用 dsh-timeline 承载任务清单，不装上游这一条",
      "@deepseek-ai/dsh-action-cards": "答案下方的操作卡片：用途未明（试验性），本部署不装配",
      "@deepseek-ai/dsh-client-ui-action-cards": "同上，客户端半：本部署不装配",
    },
    // **我们用自己的实现替换了**的上游包：功能都做了，只是不装上游那一条。
    // 与 `exclude` 分开是**语义**要求：混在一起，「不做」与「替换」就分不出来了。
    superseded: {
      "@deepseek-ai/dsh-client-ui-shortcuts": "本仓 @morlay/zephyr-app/client 的 Shortcuts 契约",
      "@deepseek-ai/dsh-shared-texture": "本仓 zephyr-app/client 的槽位渲染面",
      "@deepseek-ai/dsh-client-ui-brand-official": "本仓 zephyr-ui 的品牌配置",
      "@deepseek-ai/dsh-client-ui-cordis": "本仓 zephyr-app/client 的加载器面",
      "@deepseek-ai/dsh-client-ui-entry-customization": "本仓 zephyr-app/client 的入口装配",
      "@deepseek-ai/dsh-host-webserver": "本仓 zephyr-app 的 WebServer 契约与 MuxServer 接管 HTTP/upgrade 路由注册",
      "@deepseek-ai/dsh-client-modules": "本仓 zephyr-dev 的 client-modules / federation 接管 __DSH_BOOT__ 入口图与 bundle 投递",
      "@deepseek-ai/dsh-otel": "本仓 zephyr-app 的 otel-logger.service.ts 接管 OTLP 日志通道",
      "@deepseek-ai/dsh-client-hmr": "本仓 zephyr-dev 的 dev-hmr / federation 接管客户端图与重建 bundle 投递",
    },
  },
  // typert 三件套（`lib/typert.{host,client,remote-client}.ts`）：`@local/typert-generator` 按 AST 合成
  // 方法面（源码）与类型面（`target/dts` 声明树，缺了就补一次）。
  { type: "typert" },
  // 只编不得不编译的 addon（`.node` 是二进制产物，源码面消费不了）。
  { type: "native" },
];
