# 如何写

写代码时守的约束。判据是命令，不是口头约定：`just lint`（类型 + 规则）、`just audit`（面边界 / 依赖声明 /
扩展边界）、`just build`（出口能出活）。任一红就是不合规。

## 判据一览

| 判据       | 命令                                     | 判什么                                                                                                     |
| ---------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 类型与规则 | `just lint`                              | oxlint `typeAware` + `typeCheck`（[`.oxlintrc.json`](../../.oxlintrc.json)），全仓                         |
| 面边界     | `just audit`                             | root / ui / server 互相越界即红                                                                            |
| 依赖声明   | `just audit`（`--write` 一键删）         | 声明却没有用到的依赖即红；「必须保留」的判据只在 [`rules.ts`](../../devpackages/devkit/src/audit/rules.ts) |
| 扩展边界   | `just audit`                             | `packages/agent-ex/*` 的入口越界与扩展间互相依赖                                                           |
| 出口能出活 | `just build`                             | 每个有 TS 源码入口的包（`exports` 的值指 `./src/*`）产物与 `exports` 对得上                                |
| 格式       | `just fmt` / `pnpm exec oxfmt --check .` | 换行、引号、表格对齐                                                                                       |

## 分层与依赖方向

依赖只许向下：`apps/*` → `packages/agent-ex/*` → `packages/agent/*` → `packages/zephyr/*` →
`vendor/deepseek-harness`。分层与落点的索引在[系统设计](../designs/20260917-系统设计.md)；各层职责、三种形态
（适配行 / 本地实现 / 本地新增）与层判据在层设计：[框架层](../../packages/zephyr/.agents/designs/20261113-框架层.md)、
[能力层](../../packages/agent/.agents/designs/20261113-能力层.md)、
[扩展层](../../packages/agent-ex/.agents/designs/20261113-扩展层.md)、
[装配层](../../apps/zephyr-custom/.agents/designs/20261113-装配层.md)、
[工具链层](../../devpackages/.agents/designs/20261113-工具链层.md)。这里只留判据。

- **反向依赖即错**：`agent` 不 import `agent-ex`；`zephyr` 不认识任何域包；装配面只写清单。
  判据：`just audit` 的「扩展边界」与「面边界」两项。
- **上游只读**：`vendor/**` 与 `node_modules` 不许手改；改上游只走 `just vendor sync` / `patch` /
  `vendor` / `prebuild`（[vendor 的 justfile](../../vendor/justfile)），入口是
  [zephyr-upstream-sync 技能的脚本](../skills/zephyr-upstream-sync/scripts/upstream-sync/src/cli.ts)。
  判据：`git status vendor/` 为空。
- **上游知识只出现在适配行**：上游的类型、字符串标识、私有字段名不泄漏到消费侧；替换实现走同一令牌的
  第二个适配器。判据：`just audit` 的「上游包唯一化」——同一上游包的同一个面（`pkg#host` /
  `pkg#client` / `pkg#remote`）只该有一个本地 owner（`zephyr` 组豁免）。

### 域包的三层（`endpoint` / `server` / `ui`）

一个域包按**职责**分三层，文件放哪一层由「它是什么」决定，不由「谁用得多」决定：

| 层          | 放什么                                                                                                                                                                                                  | 不该有                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `endpoint/` | **接口定义**：`@RemoteGroup({ name })` 契约类、请求/应答类型、组名函数                                                                                                                                  | 实现、`$mount`、UI                                           |
| `server/`   | **host 侧实现**：`extends <Endpoint>` 的实现 + `registerRemoteGroup(实现)` + 端点服务（`*EndpointDefault`）、host 能力服务                                                                              | client 形态、UI                                              |
| `ui/`       | ① **客户端形态**：`@RemoteClient() class <Xxx>EndpointClient extends <Endpoint>`——消费端点、转成 client，**在 `onInit` 里 `$mount(remoteDescriptorsOf(<Endpoint>))`**；② **本组 UI 组件/槽位**，只消费① | 契约（`*.contract.ts` 归 `endpoint`）、只做挂载的 binding 类 |

**上层（对话域）二次组装**：把各组的 `ui/` 拼起来，定义它自己的组装层契约（`ui-session` / `ui-conversation` …）；
它不定义别组的端点契约、不实现别组的 host。

判据：

- **没有 `*.binding.ts` / `*mount.ts` 这种「只做 `$mount`」的类**——挂载是客户端形态自己的 `onInit`；
- **`ui/` 里没有 `*.contract.ts`**——契约在 `endpoint/`；
- **`endpoint/` 里没有实现**（`extends` 别的类、`registerRemoteGroup`、`inject` 业务服务都不该出现）；
- **`server/` 里没有 `@RemoteClient()`**——那是客户端形态；
- 判据可查：`rg -l 'RemoteClient' <pkg>/src/server`、`rg -l 'extends .*Endpoint' <pkg>/src/ui | xargs rg -L 'RemoteClient'`、
  `rg -l 'binding\.ts|mount\.ts' <pkg>/src/ui`。

## 换上游抽象

- **上游已有等价能力时，我们的同义抽象就是多余的**——不因「已有消费方」而保留。剪法是**消费方改用上游**，
  不是「我们的实现内部调上游」（后者仍是一层要跟的壳）。
  判据：逐个成员问「它承载了什么上游没有的语义」——答不出就删，答得出就只留那一句。
  实例（同一次改动里两侧的结论不同，别按文件一刀切）：`SessionBranch.forkFrom` 的**实现**答不出（剪）；
  当时的 `SessionBranching.fork` 里「fork 时换 cwd」那一句答得出（留，且只留那一句）——`Workspace.attachSession`
  校验的是**存储 header 的 cwd**，而上游 `session/fork` 固定用源会话的 cwd 且没有改 cwd 的面。
  注意「答得出」只说明它不是空壳，**不说明产品要它**：那一句最终随端口一起删掉（产品决定不做那个动作，
  见[不做跨工作区复制](../adrs/20261126-不做跨工作区复制.md)）。
- **换上游抽象时逐参数比对语义，不只比对签名**：签名一样 ≠ 语义一样。
  `atSeq: number` 两边都是 number，但「吸附到下一个 `turn/end`」与上游的「精确 inclusive」决定切在哪一条
  事件上；省略时的默认边界也不同（我们取最后一个 `turn/end`，上游还取它之后的独立事件）。
  判据：改调用点之前把每个参数的**边界语义**写成一行（边界值 / 省略 / 越界三者都要），两边不一致的摆进交付，
  不自行决定产品行为。

## 面边界

包内四个面：`root`（包根的 `index.ts` 与同目录的一文件一类型）、`server`、`ui`、共享面
（`contract` / `endpoint`）。越界由 [`package-audit.ts`](../../devpackages/devkit/src/audit/package-audit.ts) 判：

| 从 → 到                        | 允许                                                | 判据（越界即红）                             |
| ------------------------------ | --------------------------------------------------- | -------------------------------------------- |
| `ui` → `server`                | 不许                                                | `ui→host`                                    |
| `ui` → `root`                  | 只许类型与纯函数，不许 `*.service.ts` / `*.host.ts` | `ui→host`（按目标文件名判）                  |
| `server` → `ui`                | 不许                                                | `server→ui`                                  |
| `root` → `server` / `ui`       | 不许                                                | `root→face`                                  |
| `contract` / `endpoint` → 任意 | 只许类型与纯值                                      | 审计跳过共享面；靠 `just build` 与包层规范守 |

- **判据只覆盖生产代码**：`__tests__` 不参与面边界（测试装整个应用是正当的）。
- **装配面只写清单**：`apps/zephyr-custom` 的 `providers: [...]` 与 `zephyr.config.ts`；生命周期归
  `@morlay/zephyr-cli`。判据：`just custom build` 能构建 + 清单评审（apps 不设测试门禁）。
- **浏览器半不引宿主专属的包根**：包根若只出宿主面（例：permission 的包根带三个宿主 service，远端身份在它的 `./endpoint`），浏览器半只引它的 `./contract` / `./endpoint`。`@morlay/zephyr` 的包根两端共用（DSL 与装配内核是同一份，浏览器里 cordis 是合法运行期），框架的浏览器面与类型断言工具是 `@morlay/zephyr-app/client`——这两者的用法按[框架层设计](../../packages/zephyr/.agents/designs/20261113-框架层.md)。
  判据：`grep -rn 'from "@morlay/dsh-permission"' packages/*/*/src/ui packages/*/*/src/client` 去测试后为 0（引一次就把三个宿主 service 拖进前端 bundle）；这些面里 `from "node:` 也为 0。

## 依赖声明

- **运行期用到什么就声明在运行期面**：源码 `import` 的包进 `dependencies`（宿主必须提供、我们不 import
  的契约进 `peerDependencies`）；只在测试里用的进 `devDependencies`。
- **声明未用就是死依赖**：`just audit` 报「声明未用」；AST 看不见的五类（自引用、`@types/*`、
  清单的 scripts 字段、清单其它字段、生成物运行时）由 `keepReason` 保下，想放宽先改
  [`rules.ts`](../../devpackages/devkit/src/audit/rules.ts) 与它的 `rules.spec.ts`。
- **转译器注入的 helper 不声明、由构建内联**：rolldown 的 oxc 降级 legacy 装饰器时会现写一条
  `@oxc-project/runtime/helpers/*` 的 import，源码里没有它。它由 `devkit build` 打进产物（产物里只剩
  那几个 helper 函数），发布包**不声明**它——声明了就得跟着 rolldown 的 oxc 版本线走，而消费方装不到它
  就是启动即 `Cannot find package`。判据（`dist` 里没有这条裸导入 + 干净 node 进程能加载）见
  [devkit 如何验证](../../devpackages/devkit/.agents/standards/how-to-verify.md)。
- **包内测试走包名**（`@morlay/<包>/<面>`）：测试是唯一每次 CI 都跑的消费方，它顺带守住 `exports`。
  自引用因此要在 `devDependencies` 里写自己的包名（`keepReason` ② 认这个理由）。
- **上游依赖不进装配面**：应用只声明它自己 import 的包与按字符串引用的包（`remoteDescriptor("<包名>")`
  这类），其余由提供方声明。判据见 [`apps/zephyr-custom/README.md`](../../apps/zephyr-custom/README.md)。

## 包出口

- **发布形态**：有 TS 源码入口的包统一产物包（`dist` + `.d.mts`）；`@morlay/dsh-oxc-node` 保持手写
  `register.mjs` 单文件；`devpackages/**` 私有、只出源码。发布集合、版本与通道见[设计 npm 发布线](../designs/20261118-npm发布线.md)。
- **清单由构建写回，不手写**：`exports` 与 `publishConfig.exports` 由 `devkit build` 按入口与产物写回——
  顶层指源码（工作区内直连 `src/**`），发布态指 `dist` 产物；手改会被下一次 `just build` 覆盖。生成规则见
  [设计 构建与审计](../../devpackages/devkit/.agents/designs/20261118-构建与审计.md)。
  **package.json 出口每个包都有**（`import.meta.resolve("<包名>/package.json")` 靠它）。
- **按面开出口，不凑数**：出口键写成 `"./<面>"`，面名是 contract / endpoint / server / ui / testing；
  谁有消费方谁开，没有消费方的面不开（多一条出口就是把同一份东西列两遍）。testing 面只给测试用。
- **加面 = 加文件 + 清单**：`src/<面>.ts`（或 `src/<面>/index.ts`）与入口声明同笔改。入口由 `devkit build`
  从 `exports` 推导——**没有第二份入口清单**（包内不挂 `tsdown.config.ts` 与 `build` 脚本）。
  清单由构建写回，手改无效。
  判据：`just build` 后产物目录里有同名文件，且包内测试按包名解析得到。
- **同一个包不能有两份构建入口清单**：两条链的入口集不同就会**慢慢分叉**（一份配置列了 `src/preload.ts`、
  `exports` 没列），而分叉的后果是「一条路径好、另一条**静默坏**」——坏的那条还常是天天用的 dev。
  判据：`rg -n 'tsdown|rollup|esbuild|webpack' <包目录>` 里若出现第二份配置，**要么删，要么让它从同一份
  `exports` 推导**；跨包的第二条链（如 `desktop bundle` 自己先构建壳）也必须调同一个 `devkit build`。
  实例：`zephyr-desktop-shell` 的 preload 只写在不参与构建的 `tsdown.config.ts` 里，于是 `desktop bundle`
  有 `dist/preload.mjs`、`desktop dev` 没有——壳的四张桥与 `<html data-platform>` 全缺，表现是
  「界面能开、桌面能力全无」（真机证据：渲染进程控制台一句 `Unable to load preload script`）。
- **浏览器半只有两种出口**：`./ui` 是**纯 ESM** 面（zephyr 前端装配用）；`./client` 只给 dsh 插件
  （`dsh.bundle` 且有前端的包），发布态按「库 + 工厂」两条条件。两者并存，不互相替代；node 专属实现
  与宿主 service 留在包根——包根只出宿主面时，浏览器半只引它的 `./contract` / `./endpoint`（见[面边界](#面边界)）。
- **bundle 包（dsh 行入口）是固定目录形态，不开源码出口**：`src/dsh-bundle.ts` 具名导出 `name` /
  `inject` / `apply`（行插件本体，`unwrapExports` 取命名空间），另导出 `rows` 作为 patch 的行清单；
  浏览器半是固定文件 `src/dsh-bundle.client.ts`（同名三件套）。没有 `src/index.ts`——包根就是
  `dsh-bundle.ts` 的产物。清单里 **`exports` 是空对象**（源码不被当库消费），构建按固定文件认出 bundle
  包并推导入口；发布态出口由 `devkit build` 写进 `publishConfig.exports`：`.` → `{ "default":
  "./dist/index.mjs" }`（**没有 `types`**：bundle 包不出 `.d.mts`）、`./package.json`、
  `./cordis.patch.yml`，有浏览器半时再加 `./client` → `{ "default": "./dist/client.cjs" }`，包根有
  `locale/en.json` 时再加 `./locale/*.json`。
  开发态只走 `provideXxx()` 清单，不从 bundle 包的产物装配。
- **发布给 dsh 的插件面随包走**（形状照[上游 terminal-bundle](../../vendor/deepseek-harness/packages/experimental/terminal-bundle/package.json)）：
  顶层 `"icon": "./icon.svg"`，`locale/<lang>.json` 写 `meta.title` / `meta.description`（中文 `zh.json`、
  英文 `en.json`），两样都进 `files`。`icon` 与 `files` 是**手写字段**（构建不写它们）；`./locale/*.json`
  出口由构建按 `locale/en.json` 是否存在补。消费方是上游 [`readPluginMeta`](../../vendor/deepseek-harness/packages/boot/app-boot/src/package-meta.ts)：
  `<包>/locale/en.json` 走 exports 解析后读同目录全部字典，`icon` 按清单相对路径直接读文件
  （SVG / PNG / JPEG / WebP，≤256 KiB）。没有 `docs/` 就不写 `meta.detail`，也别造空目录。
- **`dsh.bundle` 指产物里的 patch**：bundle 包写 `"dsh.bundle": { "patch": "./dist/cordis.patch.yml" }`——
  patch 是构建产物（实际发布物是 `dist/cordis.patch.yml`，发布态另有 `./cordis.patch.yml` 出口指同一文件），
  不是包根下的源文件；行清单声明在包的 `src/dsh-bundle.ts` 的 `rows`（首行「由 … 生成，请勿手工编辑」）。
  判据：`just build` 后 `dist/cordis.patch.yml` 存在，清单里的 `dsh.bundle.patch` 指向它。
- **发布包带 `prepublishOnly`，内容调 `devkit build`**：写成 `"prepublishOnly": "pnpm exec devkit build --filter <包名>"`。
  发布时忘了先构建，发出去的就是旧产物或
  根本没有 `dist`；`devkit` 的 bin 在根上，包目录里 `pnpm exec devkit` 解析得到。判据：`just audit` 的
  「发布包带 prepublishOnly 且调 devkit build」。
- **`publishConfig.exports` 只在发布包上有意义**：它是**整体替换**，键集合必须覆盖顶层
  `exports` 每个键（外加 `./package.json` 与只发布态入口），漏一个键就是发布包少一个面；`private: true`
  的包只写 `exports`，不写 `publishConfig` / `engines.dsh`。
- **`engines.dsh` 只写在发布包上**（`private` 不是 `true`；`@morlay/dsh-oxc-node` 没有 TS 入口，也不写）：范围与 [`mise.toml`](../../mise.toml) 的
  `DEEPSEEK_HARNESS_VERSION` 同源，跨 major.minor 就换新范围。判据：
  `grep -h '"dsh"' packages/*/*/package.json` 与 `mise.toml` 对照。
- **应用图标随包走**：`icon.svg` 在应用包根、`files` 里带上，`zephyr.config.ts` 的 `desktop.icon`
  指向它（当前唯一实例是 [`apps/zephyr-custom`](../../apps/zephyr-custom/zephyr.config.ts)）。
  判据：`files` 含 `icon.svg`，且 `icon` 指的文件存在。

## 类型

- **类型口径只来自根 [`tsconfig.json`](../../tsconfig.json)**：`strict`、`noUncheckedIndexedAccess`、
  `exactOptionalPropertyTypes`、`include: ["**/*"]`；**类型检查由 `just lint` 承担**（`typeAware` +
  `typeCheck`），本仓没有独立的 `tsc` 步骤。
- **另有两份非口径的 tsconfig，新增第三份要在文件头写清用途**：
  [`devpackages/typert-generator/tsconfig.json`](../../devpackages/typert-generator/tsconfig.json)（包内自检）
  与
  [zephyr-app 的 federation 解析用 tsconfig](../../packages/zephyr/zephyr-dev/federation.resolve.tsconfig.json)
  （rolldown 的模块解析输入，不是编译）。
- **声明树是产物，不进 git**：`target/dts` 由
  [`@local/dts-prepare`](../../devpackages/dts-prepare/src/dts.ts) 的 `ensureWorkspaceDts` 生成，是
  [typert-generator](../../devpackages/typert-generator/src/index.ts) 的输入；各包 `dist/*.d.mts` 由
  `devkit build` 从这棵树按入口聚合（不再有第二个出声明的地方）。`tsc -b` 只在需要类型图时手动跑。
- **外部 API 的形状以 d.ts 为准，不以我们写的注解为准**：Electron / DOM / node 的事件与回调参数，
  **先去 d.ts 读一眼**再写注解——注解是我们自己写的，运行时是别人给的，两者不一致时编译器不会说话。
  这类错最隐蔽：代码看着对、类型看着也对、运行时不生效（兜底还会把它藏起来）。
  判据：写外部事件/回调类型时先
  `grep -n 'interface IpcMainInvokeEvent' -A 16 node_modules/.pnpm/electron@*/node_modules/electron/electron.d.ts`
  看一眼字段表；**注解里出现 d.ts 里没有的字段就是 bug**。
  实例：`ipcMain.handle` 的事件是 `IpcMainInvokeEvent`（`frameId` / `processId` / `sender` / `senderFrame`，
  electron@45 的 d.ts 里 `senderId` 一次都不出现），我们标成 `{ senderId?: number }`——准入判据读的字段
  恒 `undefined`，于是每个浏览器面板请求都被回「不是本窗口的请求」，而调用方不读返回值，界面上只是「点了没反应」。
- **装配入口的类型断言是双刃**：`ctx as never` / `as unknown` 用在 `bootstrapApplication({ ctx })` 这类装配边界上，
  `ProvidersCoverage` 的「清单是否自足」会从编译期消失，缺行只以「运行期拿到 undefined / 拿到别人的服务」出现
  （[ADR hosted 采纳宿主同名服务](../../packages/zephyr/.agents/adrs/20261202-hosted采纳宿主同名服务.md) 里发布线 `remote` 那条就是这么静默的）。
  判据：装配入口不出现拿 `as never` 传 `ctx`；确有必要时在同一行上方写明「上游类型与运行期形状不同」+ 一条运行期判据（谁在 boot 时断言、断言什么）。
- **跨边界 id 用 branded 类型，不做裸 `string`**；跨包契约由契约包显式导出，消费方只引用。
- **`import type {} from "<上游包>"` 只用于把上游的 `declare module` 扩展带进 program**；用的时候必须在
  同一行上方写明这一点（`// 空导入只为把上游的 declare module 扩展带进 program（上游没导出该面类型）；运行期零边。`）。
  面类型优先具名导入；只有上游没导出时，才用 `Context["<服务名>"]`（或该面成员的索引类型）+ 空导入。

## 令牌与依赖注入

- **有实现类的服务就用契约类当令牌**：`@Injectable() abstract class`，名字是类名的连字符化形（同时是
  cordis 服务名与 dsh 行 id，见 [`token.ts`](../../packages/zephyr/zephyr/src/token.ts)）。
- **不自己 `new InjectionToken`**：即使「没有实现类、由上游行在 mount 期按名字发布」，令牌也用
  `@Injectable({ name })` 抽象类（`name` 显式对齐上游服务名，不靠派生）。判据：
  `rg 'new InjectionToken' packages --glob '!**/__tests__/**' --glob '!**/dist/**'` 应为 0。
  理由（与 `InjectionToken` 的差别）：实现只能 `extends` 契约 → 编译期有约束；成员可以逐个声明，
  配 `AssertCovered<上游面, 契约>` 做完整性守卫；`fromCordis(契约, 上游插件)` 直接可用。
  面类型优先具名导入；上游没导出时用 `Context["<服务名>"]`（配下面「类型」一节那条空导入注释），
  成员签名写 `abstract readonly x: Face["x"]` 直接取上游那一面，不手抄、也不写 `unknown`。
- **依赖写成字段注入**：`inject(Token)` / `inject.optional()` / `inject.all()`；不写 `static inject`
  数组、不按字符串 `ctx.get("名字")` 取服务。装配语法（`provide` / `without` / `configure` /
  `fromCordis` / `toCordis`）的唯一 home 是
  [框架层的装配语法](../../packages/zephyr/zephyr/.agents/standards/how-to-write.md)。
- **按名字读服务只有一个例外，且必须先证明成环**：只有「`inject` 表达不了」时才可以
  `rowCtx.get("<契约派生名>", false)` 晚绑定读。**成环要证明，不能当借口**——三条判据缺一不可：
  ① **给出具体环**：`A → B → A` 的**每一条边**都要指名（谁 `inject(谁)`、在哪个文件哪一行），
  不是「感觉会成环」；② 名字必须等于某个 `@Injectable()` 契约类的派生名（`rg` 能对上那个类）；
  ③ 读到的面按**契约接口**收窄（`{ resolve?(id: string): T | undefined }` 这种），不写 `unknown`。
  三条都写在同文件注释里；现状唯一实例是
  [`remote.service.ts`](../../packages/zephyr/zephyr-app/src/client/remote/remote.service.ts) 读
  `client-scope-resolver`。**晚挂载的服务是第二类合法场景**，见下一条。
- **`inject.optional` 只在「装配期必然就绪」时用**：它在装配期求值一次，读到 `undefined` 之后**不再更新**。
  服务若可能挂在**后一段清单**里、或可能被 `without` 剔除，就改成**调用时读**：`onInit(ctx)` 存 ctx，
  用 `ctx.get("<契约派生名>", false)` 取，并把「它为什么是晚挂载的」写进同文件注释。
  **判不出「必然就绪」就用调用时读** —— 装配期求值的错只在后挂载时暴露，而那是最难查的一类。
  **跨包消费 + 提供方各自 `apply`（app 清单 vs bundle）→ 不用判，直接调用时读**：bundle 形态下两段是常态，
  形状就能判。实例：[`serve.service.ts`](../../packages/zephyr/zephyr-dev/src/http/serve.service.ts) 读 `connection`——
  那条服务由**另一段清单**（上游宿主行）发布，我们要的 `authorizeIndex` 还只有 host 侧才有，所以按名字在**调用时**读。
  正例：[`SessionDerivedStateRdb` 的 `lookup`](../../packages/agent-ex/session-rdb/src/data/store/derived-state.ts)
  （两条理由逐条写明：`sessionProjectionCache` 晚挂载、且本包实现 `implements` 上游契约因而令牌不等；
  `tokenMeter` 读的是上游 private 字段 `states`，任何契约都不覆盖它）；**踩过的形状**：对另一段清单里的服务写
  `inject.optional(SessionControllerService)`，装配期读到 `undefined`，症状是「派生报『装配里没有 sessionController』」，
  改成 `onInit` 存 ctx + 调用时读才通（那条派生链已删，形状仍成立）。
  **第二实例（跨包 + 两段 apply，且有实测症状）**：
  [`server-hmr.ts`](../../packages/zephyr/zephyr-dev/src/internal/server-hmr.ts) 的 `ServerHmr` 读 `MuxServer`。
  **现象**：dev 形态下「传输层忙碌判据」**静默缺席** —— 有在途调用照样换树（不是装配报错，是行为错）。
  **为什么以前没抓到**：判据把 `MuxServer` 与 `ServerHmr` 塞进**同一份** `providers`，而真装配是两段
  （`devProviders()` 叠在前、应用清单在后）—— 夹具按「我们以为的装配」写，缺陷被夹具盖住。
  **修法**：`onInit(ctx)` 存 ctx + 调用时 `ctx.get("mux-server", false)`。
  判据（本节）：`rg -n 'inject.optional' <包>/src` 的每一处都要能说出「它装配期为什么必然就绪」；说不出就改。
  改成调用时读的那一处，判据要给**能反向变红的证据**：装配形状按真的两段写（不塞一份）、先钉形状
  （后段挂了才有那条服务）、轮询周期压到与断言等待同量级 —— 本实例第一次就是假绿（默认 200ms 时
  「忙的时候没换树」是空断言），压到 5ms 后临时改回装配期求值才红在正确的那条断言上。
- **写上游名（alias）的前提是「上游那份与我们的面等价」**：`@Injectable({ name })` 同时管两件事——
  **adopt**（宿主已有同名服务就用它，我们的行被 `hosted()` 跳过）与 **publish**（让上游按驼峰名读到我们）。
  等价不是「看起来一样」，而是**可执行的反例**：把我们的 provider 从清单里拿掉再跑一遍，扩展还能跑且行为不变。
  对不上就别写 alias，否则「少装一行」会变成「装了别人的」且不报错（[ADR hosted 采纳宿主同名服务](../../packages/zephyr/.agents/adrs/20261202-hosted采纳宿主同名服务.md)、能力对照见 [扩展必须能在两套装配里跑](../../packages/zephyr/zephyr-app/.agents/designs/20261126-扩展必须能在两套装配里跑.md)）。
  判据：`rg '@Injectable\(\{ name:'` 的每一处，实现若不是 `fromCordis(...)` 适配行，就必须能列出与上游面的逐成员对应；列不出就用派生名自带实现。
- **发布线的装配清单要自足**：bundle / 应用的 `apply` 不许靠宿主提供它消费的服务——`inject(X)` 必须在
  「只有本清单的 providers」下能解析。两种坏法要分开看：**解析不到**（宿主缺这条，B 里会挂，响亮）；
  **解析到但不是我们的实现**（更危险，B 里静默用错，优先处理）。
  判据：同一份清单用 `bootstrapApplication({ providers })`（不传宿主 `ctx`）boot 一遍，每个 `inject` 都指向我们清单里的那一行；
  传宿主 `ctx` 时不许用 `ctx as never` 之类的断言绕过 `ProvidersCoverage`。

## 代码约定

- **不许增强上游的运行期契约**：不给 `Context` / `Events` 这类合并接口加成员。**例外是上游自己约定的
  类型扩展点**（CSS 模块声明、`@deepseek-ai/dsh-client-ui-slots` 的 `SlotMap` 这类声明面），
  每处要在同文件注释写清「谁贡献了哪个键、为什么必须在这里声明」。判据：
  `grep -rn 'declare module "@deepseek-ai' packages` 的每一处都能在上游找到同形的扩展点。
- **外部 I/O 可注入**：数据根、目录、时钟、网络作为构造参数或 `AppEnv` 契约给
  （[`zephyr-app` 的 `AppEnv`](../../packages/zephyr/zephyr-app/src/app-env/app-env.contract.ts)：
  `dataDir` / `profileDir` / `dev` / `devFiles`）；运行期读 `process.env` 只许两类——显式开关
  （`DSH_TRACE`、`DSH_BUNDLE_*`）与「按配置给的变量名读密钥」（`apiKeyEnv`）。
- **每个 `dispose` / `release` / `undo` 都要能指出调用点**：只有实现、没人调用 = 死代码，而资源仍然漏着。
  这种「补了实现但没补调用点」最隐蔽：有方法、有测试、lint 绿，看着就做完了。
  今天的五个实例都是同一类：`getVersion: () => 0`（有方法、不接真实值）、`scopeRevision` 恒 0（有字段、从不 notify）、
  `transport` 私有（注释说可替换、没出口）、storage shim 无 `dispose`（全局替换、不还原）、
  以及 `dispose` 已实现但无人调用（HMR 重跑入口时旧内存表被覆盖、数据静默丢失）。
  判据：**写 `dispose` 的同时写下调用它的那一行**；生命周期归容器（`bootstrapClient` / `onInit` 的 `ctx.effect` /
  `onDispose`），不归「谁想得起来谁调」。自查：`rg -n 'dispose|release' <本包 src>` 里每个定义都能指到一处调用。
- **兜底要「让缺失可见」，不是「让缺失不崩」**：一个「没坏透就继续」的兜底会把故障藏进日常使用——
  看着能开、能用，缺的是能力。上面三条（`getVersion: () => 0`、`dispose` 无调用点、preload 缺）都是这一类：
  系统不崩，缺失静默。判据：写兜底前问「缺了它，谁会知道？」——若答案是「没人」，兜底就换成**启动期硬判 +
  一行可定位日志**（壳的做法：`openWindow` 缺 `dist/preload.mjs` 就不开窗并记 `加载 preload`）。
- **oxlint 的 `no-sync` 规则全开、无豁免**（[`.oxlintrc.json`](../../.oxlintrc.json) 的 `error`）：运行时、测试与
  脚本一律用异步 node API。仅 `node:sqlite` / better-sqlite3 这类驱动语义例外。
- **注释与记录的分工：事实归测试，理由归 `.agents/`，注释只留代码表达不了的那一点。**
  **文档与测试用例是唯一事实**。注释一旦复述实现或陈述事实，它就成了一份会漂的第二真源，而它
  **漂了不会红** —— 下一个人会照着错的注释做决定。踩过的三种形态：
  ① 陈述事实而实现没做到（`bootstrap.ts` 说「不写 `name` 时是 `zephyr-*` 派生名」，`token.ts` 的
  `hyphenate` 并不加前缀）；② 陈述前提而前提不存在（`client.contract.ts` 说「混合装配会撞 `connection`」，
  而双端是两个 ctx，撞不了）；③ 陈述能力而面不满足（`web-server.contract.ts` 说「上游按 `webServer` 读它」，
  上游确实读，但我们缺 `renderIndex` 等 5 个成员）。
  允许写三类：**外部约束**（「必须在本行 `onInit` 之前调」）、**非显然副作用**（「会写盘」）、
  **与外部系统的契约**（「上游按这个名字读」—— 但必须同时可验证，指得出用它的那一行）。
  不许写：复述实现、陈述事实（该有测试）、设计理由与取舍（归 `.agents/`）。
  判据：新注释里不出现「原来 / 曾经 / 已废弃 / 被 X 取代」；出现「不写时是 / 总是 / 一定 / 会」这类事实陈述时，
  先问「这条有对应的用例吗」—— 没有就先写用例，用例写不出来说明这条注释在猜。
- **导出的 API 用 JSDoc**：`/** … */` 首行是一句话结论，参数与返回值用 `@param` / `@returns`；
  签名自明的参数说明可以省。判据：`just lint`；风格照
  [`from-cordis.ts`](../../packages/zephyr/zephyr/src/compat/from-cordis.ts)。
- **文件以单个换行结尾**：`pnpm exec oxfmt --check .` 判。

## 日志

一个出口一处名字：名字交给 logger，消息里不拼 `[xxx]` 前缀。级别按用途分，不一律 `log`。

| 在哪                                              | 出口                                                                                                                           | 怎么写                                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| cordis 树内（`packages/**` 的行、宿主、CLI 装配） | `ctx.logger(name)`（`@morlay/zephyr` 的 `Logger` 契约；`LoggerExporterDefault` 接 stdout，严重级别落 stderr）                  | 失败 `warn` / `error`；里程碑 `info`；逐包 / 逐请求的细节走 `traceOf(ctx, name)`，由 `DSH_TRACE=1` 开 |
| 壳（Electron 主进程，没有 cordis 树）             | `shellDebugOf(env)` 的 `log` / `fail`（[`debug.ts`](../../packages/zephyr-desktop/zephyr-desktop-shell/src/debug.ts)，stderr） | 生命周期与失败；`fail` 不受 `ZEPHYR_DESKTOP_DEBUG` 开关吞掉                                           |
| 注入到页面 / preload 的脚本（浏览器里跑）         | `console`                                                                                                                      | 原样保留，代码里写明理由                                                                              |

- **键名用 `.` 分层、不带空格**（`seed.bundles`）；**值走参数不拼文本**：cordis 的 `meta` 是 logger
  实例级的，结构化字段只能作 `%o` 参数传（[`trace.ts`](../../packages/zephyr/zephyr-dev/src/internal/trace.ts)）。
- 判据：`grep -rn 'ctx.logger(' packages` 与 `grep -rn 'traceOf(' packages` 对得上；新增日志不新开出口。

## 可测试性接缝：装配期注入，且有真实消费方

- **注释里写「测试可以替换」，就必须留出口**——`private` 字段 + 注释是假出口。
  反例与正例都在 `RemoteDefault`：`transport` 是 `private`，但旁边留了 `useTransport(transport)`（5 个测试用它），所以那个「测试可替换」是真的。
- **出口要按「消费方」决定形态**：装配期决定（一次性）用注入；确有运行期替换需求（如测试中途换传输模拟断线）才保留可变方法。
  先有消费方再开口；没有消费方的能力不要开口（见 `sessionAdmin.observeState` 被否的先例）。
- **加新接缝前先 grep 现有出口**：`rg -n 'useTransport|inject.optional'` —— 同一能力两套入口比没有入口更坏（今天差点给已存在的 `useTransport` 再加一个 `RemoteTransportSource` 契约）。
