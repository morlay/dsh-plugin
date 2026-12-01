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
  { type: "rm", glob: "packages/bundle" },
  { type: "rm", glob: "packages/sdk" },
  { type: "rm", glob: "packages/context/harness-dev-context" },
  { type: "rm", glob: "packages/subagent/subagent-dsh-sdk" },
  { type: "rm", glob: "packages/subagent/subagent-codex" },
  // 扫码登录 / 私有登录链接 / 配对：它把功能绑在 web-app 提供的 `webApp` 服务上
  // （`inject: ['connection', …, 'webApp']`，且 `ctx.webApp.getAdvertisedUrl()` 是二维码的地址来源），
  // 而 `packages/bundle/web-app` 已在上面整棵摘掉——本仓的 web 层是自己的 `apps/zephyr-custom`，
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
  { type: "git", patch: "decorator-dual-protocol.patch" },
  // **源码面的转译器只由部署侧注入**（`DSH_SOURCE_LOADER`，本仓库是 `@morlay/dsh-oxc-node`）。上游会自己找
  // `tsx/esm` 的地方有两处，分别落在两个补丁里（一个文件一个补丁，避免同一文件被两份补丁各改一段）：
  // - subprocess 的 runner launch → 并在下面的 `subprocess-lazy-tsconfig-path.patch`（它本来就改那个文件）；
  // - PTC 的 `node-script` 子进程 → 本补丁（它还会清空环境变量、只留 `--experimental-vm-modules`，于是
  //   子进程落到 Node 内建 strip-only 模式，撞上 vendor 的 `.ts` 参数属性）。
  // 两处都是「缺 `DSH_SOURCE_LOADER` 就抛出说清楚的错」，不再回落到 `tsx`。
  // 本补丁还带一段**桌面部署**接缝：`DSH_PTC_ELECTRON_RUN_AS_NODE=1` 时把 `ELECTRON_RUN_AS_NODE` 透给 PTC
  // 子进程。桌面形态的 `launch.executable` 是 Electron 本体（`process.execPath`），不带这个变量子进程按
  // **应用**启动、不按 Node，loader 参数根本不生效（表现：进程活着、协议不说话、20s 超时）。
  { type: "git", patch: "source-loader.patch" },
  // 上游另有 5 个包在清单里声明 `tsx`（源码面运行时当 loader 用）。这里**不删那几行**：这些清单还会被
  // 下面的 `exports` 步骤整份改写，逐份正则删行必然踩到 JSON 的逗号（实测三种写法各坏一次），补丁里又只会混进
  // `exports` 的噪音。上面那条补丁已经去掉了两处 `tsx/esm` 回落——运行期不会再走到它，多装一个包不影响功能。
  // 销账条件：上游自己把 `tsx` 从清单里删掉（或 `exports` 步骤能按依赖名单删项）时，这段注释一起删。
  // `rrule` 的联邦产物是它的 **ESM 面**（`module` 字段 → `dist/esm/index.js`），而 ESM 入口没有 default，
  // 上游那句 `import rrulePackage from 'rrule'` 跨联邦边界就是
  // `does not provide an export named 'default'`（真机表现：整页白屏，console 里只有 vite 的两行）。
  // 产物不替消费方造 default（那会掩盖真实的导出缺失），改消费方按 ESM 的具名面写：
  // 命名空间导入，`rrulePackage.Weekday` 之类的用法照旧。
  { type: "git", patch: "rrule-namespace-import.patch" },
  // `SOURCE_TSCONFIG_PATH` 惰性求值。上游在**模块顶层**用 `fileURLToPath(new URL(…, import.meta.url))`
  // 算 tsconfig 路径；`import.meta.url` 在 vitest 的 happy-dom 环境里是 `http://localhost/…`，
  // 于是任何 import 到 `subprocess-local` 的模块（含 `dsh-sandbox` 的装配行）都会抛
  // `The URL must be of scheme file`——前后端同 spec 的装配测试因此做不了。
  // 改成一个按需调用的小函数后，加载不再依赖 `import.meta.url` 的协议。
  { type: "git", patch: "subprocess-lazy-tsconfig-path.patch" },
  // 同一处报错的**取证**补丁：`emitDisposed` 把监听器的异常收成一句 message，栈因此丢失——
  // 而 `agent/disposed` 的监听器不止 subagent 一个（上面那条判空打完后报错仍在，说明另有其人）。
  // 这里只把栈附到原来那两行 warn 后面，不改控制流。销账条件：定位到具体监听器并修好后删掉。
  { type: "git", patch: "agent-disposed-stack.patch" },
  // 认证移除：页面与资源都由自研 web 层（vite dev server）提供，这层 cookie 校验只剩阻碍——摘掉它
  // 之后所有 `/api/*` 一律 401（见 `remove-browser-auth.patch` 的说明）。
  { type: "git", patch: "remove-browser-auth.patch" },
  // 渲染期写入：`ui-model-selection` 的目录由 inject 工厂构造，而 renderer 会在**渲染期间**跑那个工厂；
  // 构造里那次 `syncInputs()` 写 store 会触发 React 的
  // "Cannot update a component while rendering a different component"（`DocumentTitle` 订阅了 store）。
  // 把首次同步推到微任务。
  { type: "git", patch: "model-selection-deferred-sync.patch" },
  // 首启 / 旧文档的 settings 段可能只有 `preference`（没有三个字体字段），而 `durableFontFamilies` 直接对
  // 可能为 `undefined` 的字段调 `normalizeFontFamily`——它在异步的 `adopt()` 里抛错，表现为一条无人接的
  // rejection（`vitest` 记成 unhandled error，全库退出码因此非 0）。给归一化加一层「不是字符串就返回空串」，
  // 与上游自己那句「hand-edited documents may hold raw input」的注释一致。
  { type: "git", patch: "theme-font-family-undefined.patch" },
  // 渲染窗口内的 store 写入：`publishRetention` 会在渲染期被调到（`ui-model-selection` 的 inject 工厂在
  // 渲染期 materialize 会话 scope → retain），同步写 sessions store 会让 React 的 `useSyncExternalStore`
  // 在渲染期间发现快照变化并报「Cannot update a component while rendering a different component」。
  // 写入批处理到微任务（结构性更新走微任务本来就是这一层的纪律）。
  { type: "git", patch: "session-retention-batched.patch" },
  // 日志字符串钉住父 buffer：`snapshotJsonValue` 复制结构但保留字符串原值——一条从大 buffer 里切出来的
  // 字符串（截断的工具结果、拼接的流、切过的 prompt）会让那个 buffer 活到日志被回收为止，长会话因此只增不减。
  // 追加时再 `structuredClone` 一次，让字符串自己拥有字节、父 buffer 随即可回收；代价是每次 append 多一遍复制，
  // 换的是长会话有界。
  { type: "git", patch: "session-log-string-flatten.patch" },
  // `connection/src/client/rpc.ts` 按值用到 `RpcId`，而 `client/api.ts` / `client/index.ts` 又把它**从这里**
  // 再导出（类型面）。类型被当值处理时（我们这边 `verbatimModuleSyntax: false`）这条链断在 `client/rpc.ts`：
  // `api/remotes` 的 client 面 `export type { …, RpcId, … } from '@deepseek-ai/dsh-client-connection/client'`
  // 会求值成运行导入，浏览器报 `does not provide an export named 'RpcId'`。补一行再导出，两侧同形。
  { type: "git", patch: "connection-client-rpc-reexport.patch" },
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
  { type: "git", patch: "tools-registrations-read.patch" },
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
  // typert 三件套（`lib/typert.{host,client,remote-client}.ts`）：`@local/typert-generator` 按 AST 合成
  // 方法面（源码）与类型面（`target/dts` 声明树，缺了就补一次）。
  { type: "typert" },
  // 只编不得不编译的 addon（`.node` 是二进制产物，源码面消费不了）。
  { type: "native" },
];
