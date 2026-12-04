# 如何验证（devkit）

devkit 是构建期与审计工具的合体：没有运行期产物，判据都不需要起服务。通用证据矩阵见
[仓库根的 how-to-verify](../../../../.agents/standards/how-to-verify.md)，这里只写本包的接缝与命令。

## 判据

| 命令                                                             | 判什么                                                             |
| ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| `pnpm exec vitest run devpackages/devkit`                        | 构建侧、审计侧与发布侧的 spec 全绿（分文件条数会漂，不写死）       |
| `pnpm exec devkit audit`                                         | 逐包判据 + 根上汇总（与 `just audit` 同一条命令）                  |
| `pnpm exec devkit build --filter <包>`                           | 单包构建与清单写回（与 `just build` 同一条命令）                   |
| `pnpm exec oxlint devpackages/devkit`                            | 规则与类型（仓库根 `.oxlintrc.json` 的 `typeAware` + `typeCheck`） |
| `pnpm exec oxfmt --check devpackages/devkit`                     | 格式                                                               |
| `pnpm install --lockfile-only` 后看 `pnpm-lock.yaml` 的 importer | 改过 `package.json` 时 lock 认识新依赖                             |

从仓库根跑（测试里有 `process.chdir` 的用例，cwd 由 vitest 的 fork 隔离）。

## 范围（`just audit` 到底扫了什么）

调用链：

```
just audit [--filter <包>]
  → devkit audit
    → node audit/package-audit.ts（cli 自己按 workspacePackages 编排，并发 8）  # 逐包判据（每包一行 JSON）
    → node audit/summarize.ts [--assembly]                               # 根上汇总（唯一化 / 端点认领差集 / 上游装配差集 / 退出码）
    → node audit/{docs,deploy,package-dirs,repository-fields,fixture-files,endpoint-names}-scan.ts   # 6 类全仓扫描
```

**包范围**：`pnpm -r --filter ./packages/*/*`，即 `packages/<层>/<包>` 的全部工作区包（当前 42 个）。
**不含** `vendor/**`（上游只读副本）、`devpackages/**`（工具链自己）、`apps/**`（装配清单）——它们的清单/源码
不参与逐包判据；`apps/**` 只透过端点认领差集的装配清单被读到。

**`--filter` 今天不缩小 audit 的扫描范围**（它只在 `devkit build` 生效，audit 只把它透传给汇总器）。要单包跑判据，
进包目录直接跑脚本：`cd packages/agent/dsh-xxx && node ../../../devpackages/devkit/src/audit/package-audit.ts`。

| 判据                             | 扫什么（面 / 目录 / 文件类型）                                                                              | 豁免什么                                                                                                   | 违规形态                                                                                                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 面边界（**面矩阵**）             | 每包 `src/**/*.{ts,tsx,mts}` **生产代码**（`__tests__/**` 与 `src/testing/**` 跳过）；只看相对 import | `__tests__/**`、`src/testing/**`、`exports` 指向的出口文件                          | 矩阵里没有的格（见下「面矩阵」），含 `ui→server`、`ui→包根`、`server→ui`、`contract→endpoint`         |
| 面入口（自引子出口）             | `src/{ui,client,endpoint,contract}/**` 里 `@morlay/<本包>/…` 的自引                                   | `/contract` 与 `/endpoint`（两端共用）                                              | `@morlay/<本包>`（包根）、`/server`、`/ui`、`/client`、`/testing`                                  |
| 端点面闭包（A）                  | `src/endpoint/**` + 它沿 `./`、`../contract/**` 走到的一切                                            | `src/endpoint/**` 的 **wire 描述符常量**（`TYPERT_REMOTE`）；`import type` 不算值边   | 闭包里的其它上游**值边**（`src/contract/**` 一条都不许）                                            |
| 契约 / 端点面值边（B）           | `src/{contract,endpoint}/**` 的全部 `import` / `export … from` / 副作用导入与动态 import              | 同上（按面放行 `TYPERT_REMOTE`）；`import type` 天然豁免                             | 上游值边（值的来源：承载者包根 / 承载者 `/endpoint` / 契约面自声明 + 类型对齐守卫）                  |
| 上游包唯一化（**owner 表**）     | 各包**生产代码**的上游导入——**任何形态都算**（`import type` / `export type` 也算）+ 运行期字面量        | 纯 util 上游包（无面即无 owner）、声明面 `pkg/remote`；框架层（`zephyr`）**任何面**的导入都不进红名单（但算占面的人）；其他组的 `/src/*` 只在上游没给出口面时允许 | 同一 `pkg#面` 有两个以上本地 owner（其中至少一个不是框架层）                                        |
| 非承载者不许直连上游             | 各包**生产代码**的上游导入（含 `import type`）；源码子路径按面归一化（`src/client/**` = `#client`）      | 承载者自己；那个源码子路径上游**没给**出口面（`isSourceOnlyUpstream`）；框架层                           | 某个面在本仓已有承载者（那个面的唯一正规导入方），别的包又直接 import 那个面（含源码子路径绕行）      |
| 层方向（框架层不引上层包）       | 各包**生产代码**的 `@morlay/*` 导入（含 `import type`）                                                    | 同层互引；`boot`（`dsh-oxc-node`）不是上层；工作区外的 `@morlay/*` 不知道层，不判                       | `zephyr` 的包引了 `agent` / `agent-ex` / `dsh-bundle` 的包（**架构倒置**，改的是依赖方向）           |
| 声明未用                         | 包清单三份依赖 × 源码（**含测试**）+ `scripts` + 清单其它字段 + 生成物运行时                                | 见 `keepReason()` 五条判据                                                                                 | 声明了却没有任何出处                                                                                                                                          |
| 部署值读点                       | 全仓生产文件（当前 691 份）                                                                                 | 无                                                                                                         | 包内自己算 `home`（`dshHomePath` / `homedir` / `DSH_HOME` 兜底）                                                                                              |
| 端点三面的文件名                 | `src/{endpoint,server,ui}` 里「某一组的某个面」的类（带 `@RemoteGroup` / `@RemoteClient`，或 `extends` 到某个组契约） | 不承载组的 `src/endpoint/**`（共享词汇，`session-id.ts` 这类）；`__tests__/**` | 文件名 ≠ `<组名 kebab>` + 面后缀；组名解析不出来（[见下 ④](#④-端点三面的文件名按组名对齐)） |
| 目录名 = 包名去 scope            | `packages/*/*`（42 个包）                                                                                   | 无                                                                                                         | 目录名与包名末级不一致                                                                                                                                        |
| 发布包 repository 字段           | 42 个包的清单                                                                                               | `private` 包豁免                                                                                           | 缺 `repository.directory` 或 url 与根不一致                                                                                                                   |
| 测试夹具入库                     | `packages/**/__tests__/**/fixtures/**`（33 份）                                                             | 无                                                                                                         | 夹具没进 git                                                                                                                                                  |
| 文档引用                         | 全仓 232 份 md                                                                                              | 代码/配置文件（`label-rewrite-file` 只计数）                                                               | 死链、label 与目标不符、正文里的裸路径                                                                                                                        |
| `publishConfig.exports` 覆盖     | 每个包的清单                                                                                                | 无                                                                                                         | 顶层 `exports` 的键在发布态缺                                                                                                                                 |
| deps 键字面量                    | 生产代码里的 `"remote.xxx"` 字面量                                                                          | `dynamic-face.ts` / `remote.service.ts`（名字的唯一算处）                                                  | 绕过 `remoteNamespaceKey()` 直接写字面量                                                                                                                      |
| 用了但没声明（**判据 D**）       | 每包的**全部** `import` / `export … from` / `import()`（生产 + `__tests__` + `src/testing`），`import type` 也算 | 相对路径 / 绝对路径 / `node:` / `#` 内部导入 / 协议说明符（`virtual:` 这类）/ 自引用 `@morlay/<本包>` | 生产文件缺 `dependencies`/`peerDependencies`、只声明在 `devDependencies`；测试文件缺 `devDependencies`；一处都没声明 |
| 上游装配差集（**信息行**）       | 上游每个 bundle 的 `cordis.patch.yml`（含 `config:` 里的嵌套行）× `apps/*/src/*.provide.ts` 的装配清单 | 例外表 `assembly-exceptions.ts`（35 个 bundle 整包 + 1 行，逐条带理由） | **不进退出码**：差集是待判断的候选，只打 `·` 行；`--assembly` 出完整报告（按上游包家族分组） |

## 三条规则（判据的 truth，实现按表走）

### ① 面矩阵：哪一面可以相对引哪一面

出处：`packages/zephyr/zephyr/.agents/standards/how-to-write.md:11-17`（目录布局）、`.agents/standards/ui-module.md:12`
（「`ui→host` 与 `server→ui` 为零」）、`:31`（`ui` 不引包根：包根聚合宿主实现）、`:52-57`（`endpoint` 是**两端共用
的契约**，无实现 → `ui` 引它是合法）；用户裁决：`server` 可以够包根（`*.provide.ts` 装配 root 的服务实现）、
`ui` 可以用 `contract` 与 `endpoint`。实现是 `rules.ts` 的 `FACE_EDGES`，判据在 `package-audit.ts` 的 `faceNameOf`
+ `isForbiddenFaceEdge`。

| 从 ＼ 到   | 面内 `./` | `../contract` | `../endpoint` | `../server` | 包根 | 外部包 |
| --------- | -------- | ------------- | ------------- | ----------- | ---- | ------ |
| `ui`      | ✓       | ✓            | ✓            | ✗          | ✗   | ✓     |
| `client`  | ✓       | ✓            | ✓            | ✗          | ✗   | ✓     |
| `compat`  | ✓       | ✓            | ✓            | ✗          | ✗   | ✓     |
| `endpoint`| ✓       | ✓            | ✓            | ✗          | ✗   | ✓     |
| `contract`| ✓       | ✓            | ✗            | ✗          | ✗   | ✓（上游只许 `import type`） |
| `server`  | ✓       | ✓            | ✓            | ✓          | ✓   | ✓     |
| 包根      | ✓       | ✓            | ✓            | ✓          | —   | ✓     |

豁免：`__tests__/**` 与 `src/testing/**`（「装整应用」是它们的职能，见 `isSubentryDisciplineExempt`）；
`exports` 指向的出口文件（它**就是**收拢共享契约的地方）。自引子出口只许 `/contract` 与 `/endpoint`——
包根、`/server`、`/ui`、`/client`、`/testing` 都不行（那不是它该取的东西）。

### ② 上游包的 owner：一个上游面只许一个本地承载者

出处：用户裁决「所有用到 llm 相关的都必须从 `dsh-agent/*` 引入」「边界混乱，非常容易出错」；`import type` 也会把
上游 program 拖进类型解析，是后端代码顺着类型边溜进前端的通道。

| 项       | 规则                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------- |
| owner 判定 | **任何导入都算**（含 `import type` / `export type`）——统计在 `package-audit.ts` 的 `upstreams`（`entry.static`） |
| 违规     | 同一上游包的同一个面有两个以上本地 owner → 红（`summarize.ts` 的 `conflicts`）                                 |
| 修法     | 非 owner 从**唯一 owner 的出口**取：类型 `@morlay/<owner>/contract`、值 `@morlay/<owner>`（包根）、两端共用词汇 `/endpoint` |
| `/src/*` 的例外 | **按层**（口径见下「②d 上游复用的两套口径」）：框架层（`zephyr`）直连**无条件**允许；其他组**且仅当**那个文件没被上游任何出口面转出（`isSourceOnlyUpstream`：那个文件本身不是某个 `exports` 条目的目标、根出口也没 `export … from './<file>'`）。今天能力层只剩 `@deepseek-ai/dsh-session-query/src/tracing.ts`；`/src/brand.ts` **不算**（品牌铸造由 owner 转出） |
| 不计入   | 纯 util 上游包（无面即无 owner）、声明面 `pkg/remote`（`RemoteDescriptor` 本来就多值）                          |

**②b「非承载者不许直连上游」与唯一化不是同一件事，两条都要**：唯一化按 `pkg#面` 计数，抓的是「两个人抢同一个面」；
这条判的是「面已经有主了，第三个包还直接 import 它」——哪怕桶里一直只有它一个人（「我只是路过来看一眼」）。
盲区在**写法**：同一个面写成 `@deepseek-ai/P/src/client/x.ts` 就换了桶，所以源码子路径先用 `upstreamFaceOfSource`
归一化到面上（`src/client/**` → `#client`、其余 → `#host`）。实现是 `summarize.ts` 的 `carrierOfFace` + `bypasses`。

### ②b 用了但没声明（判据 D）

出处：用户裁决「audit 还漏了测试文件的检测，导致现在 devDeps 不受依赖面的控制」。「声明未用」只判一个方向，
反向没人管，于是 `devDependencies` 成了谁想加就加的自由区：测试里随手 import 一个上游包，既不算未用（它真被
import 了）也不算未声明（没人看这一面），owner 边界在测试文件里被整体绕开。

| 来源 | 必须声明在 | 理由 |
| --- | --- | --- |
| 生产文件（`src/**`，排除 `__tests__` / `src/testing`） | `dependencies` 或 `peerDependencies` | 装发布包的人拿到的就是这两份 |
| 测试文件（`__tests__` / `src/testing`） | `devDependencies`（或 `dependencies`） | 只在开发期用 |

**声明位置不对也红**：生产文件用一个只声明在 `devDependencies` 的包，本仓 install 后能跑，用户装发布包时那个
`import` 解析不到。实现是 `rules.ts` 的 `undeclaredUsesOf` / `isExternalSpecifier` / `isTestSource`，判据在
`package-audit.ts` 的 D 段（零容忍、命中全列、无豁免表、无数字基线）。

### ②c 上游装配差集（不是判据，是信息）

上游 `base` / `web-app` 与其余 35 个 bundle 的 `cordis.patch.yml` 就是上游各 profile 的**默认装配**
（出处 `vendor/deepseek-harness/docs/architecture.md:23`）。差集回答「上游装了、我们漏了哪些行」，三份输出：
**遗漏候选**（上游有、我们没有）、**额外**（我们有、上游没有，只列出不判断）、**被 `without` 掉的**（有意，不是遗漏）。

- 能力名口径：`capabilityOf` 去 scope 去子路径（`@morlay/dsh-shell` 与 `@deepseek-ai/dsh-shell` 是同一件事）；
- 「我们装了这个上游包」= 装配闭包里装上的包**或它的值边**（`package-audit.ts` 的 `upstreamValues`）碰到它；
- 例外表在 `src/audit/assembly-exceptions.ts`：**逐条带理由**，没有「数字基线」；没进表的行一律进候选；
- **不进退出码**：候选要人判断，做成红判据等于逼人把「没装」写成「装了」。红只留给「基准一行都没读到」。

### ②d 上游复用的两套口径：按层

出处：用户口径原话「**框架侧复用走源码上游 `src/*`，不直接引用上游公开实现**」。

| 层 | 复用上游的方式 |
| --- | --- |
| 框架层（`zephyr*`） | 直连 `@deepseek-ai/*/src/*`（源码子路径）：只取需要的符号，不引上游公开实现（包根出口，会拖它的运行期依赖），也不引上层包（架构倒置） |
| 能力层 / 扩展层（`agent*` / `agent-ex*`） | 从上游面的**本地 owner** 出口取：`@morlay/<owner>`（值）/ `/contract`（类型）/ `/endpoint`（两端共用词汇） |

**为什么两套并行**：框架层的定位就是「直连上游、组装能力」。它在判据上的三个位置是同一条设计意图的三面：

- **任何面的导入都不进红名单**：同一个上游面被本层多个包共用是设计（判据④），`/src/*` 尤其如此——
  上游的包根出口会把整包运行期依赖拖进来，源码子路径只取那一个文件。但它**算占面的人**：
  上层再直连同一个面（含从源码子路径绕过去）就红 —— 那个面在本仓已经有主了。
- **反过来不许引上层包**（判据「层方向」）：`@morlay/dsh-*` / `@morlay/agent-*` 一处都不许（含 `import type`）。
  那才是反向依赖 —— 框架层一认识域，它就成了某一个域的框架，别的域装不进来（
  [框架层的四条红线](../../../../packages/zephyr/AGENTS.md) 把它写成红线①）。
- 上游**别的面**（`/client`、`/types`、包根…）同样：框架组的导入不进红名单、但算占面的人（上层再直连
  同一个面就红）。今天没有两个框架包共用同一个非 src 面的情况，所以这条的实测值是 0 —— 判据在，只是没人踩。

**不是例外，是同一件事**：框架层「直连上游」与「不认域」是一条约束的两面——直连的只能是**上游**
（`@deepseek-ai/*`），不能是本仓的上层。

判据（`just audit`，按 `packages/<组>/<包>` 的**组**判层，不按包名硬编码）：

- `summarize.ts` 的 `conflicts`（唯一化）：框架组的导入不进红名单、但算占面的人；其他组的 `/src/*` 只在上游没给出口面时豁免；
- `summarize.ts` 的 `carrierOfFace` + `bypasses`（②b 非承载者不许直连）：面已有承载者时，别的包直接 import 那个面就红（源码子路径按面归一化）；
- `summarize.ts` 的 `inversions`（层方向）：框架组的包引上层组的包 → 红（`rules.ts` 的 `isArchitectureInversion`）。

反证用例在 `src/audit/__tests__/package-audit.spec.ts`（夹具里造真的 `vendor/` 上游包，每条豁免各一条）：框架层直连源码绿、两个框架包共用同一个面绿、框架层与能力层共用同一个面红、上游没给出口面的源码路径两边共用绿、面有承载者时别包绕行红、承载者自己绕行绿、框架层绕行绿、框架层引上层包红。

### ③ 契约面的允许形态

出处：`rules.ts` 的「契约 / 端点面的上游值边」一节；`ui-module.md:52-57`（`endpoint` 是契约，两端共用）。

契约面（`src/contract/**`）只出**类型 / `abstract class`（+ `AssertCoveredStrict` / `AssertWireFace` / `implements`
守卫）/ 自声明值 + 类型对齐守卫**（`typeof import("…")["…"]`）。**转出上游值一律红**；`import type` 天然豁免。
`src/endpoint/**` 多一条：wire 描述符常量 `TYPERT_REMOTE` 按面放行（两端必须同一份身份）。

**为什么这张表要存在**：A2 那条判据曾经把「不许够包根」的适用面写宽过（连带 `server` 也判），
逼得人把服务实现搬进 `server/`——方向是错的。范围写清了，判据才不会写宽：`server` 是宿主侧，
`server/*.provide.ts` 装配 root 的服务实现是规范内结构（[目录职责](../../../../.agents/standards/ui-module.md)）。

### ④ 端点三面的文件名：按组名对齐

出处：用户原话「这样才好找，现在 subagents 都没 server」。一组 RPC 端点有三个面，文件名必须按**组名**
（契约类上 `@RemoteGroup({ name })` 的那个串，也就是 wire 上的 `<组>`）对齐——三面同一个词干，一眼看得出
是同一组的哪一半：

| 面             | 位置            | 文件名                     | 例（组 `fileUploads`）                       |
| -------------- | --------------- | -------------------------- | -------------------------------------------- |
| 契约（两端共用） | `src/endpoint/` | `<组>.endpoint.ts`         | `file-uploads.endpoint.ts`                   |
| 宿主侧（实现 / 注册） | `src/server/`   | `<组>.endpoint.ts`  | `file-uploads.endpoint.ts`            |
| 浏览器半       | `src/ui/`       | `<组>.endpoint.client.ts`  | `file-uploads.endpoint.client.ts`            |

- **词干取组名的 kebab 形态**（`fileUploads` → `file-uploads`、`sessionReferenceResolver` →
  `session-reference-resolver`）：`src/**` 的 `.ts` 全是小写，不为端点开驼峰先例。类名不跟着改——
  `LlmEndpointDefault` 仍叫 `LlmEndpointDefault`，改的只是文件名。
- **没写的那个面就不建文件**（`credentials` / `skills` 没有浏览器半）：空文件不是对齐，是噪声。
- **不承载组的 `src/endpoint/` 文件保留原名**：`session-id.ts` / `session-controller.remote.ts` /
  `balance.ts` 这类是**共享词汇**（两端共用的身份、端口、类型），不是「某一组的契约」，套上端点后缀只会
  让人以为它们有面。判据按「类是不是某一组的某个面」认，这类文件天然不进口。
- **组名只写在契约上**：宿主实现 `extends` 契约类、标 `@RemoteGroup()`（不写名字），`remoteGroupNameOf`
  沿原型链取。名字写第二遍的实现就是第二个 home，写歪只在运行期表现成 404。
- **宿主侧那个文件同时是装配**：它导出 `provide<组>Endpoint`（`provide` 的名字带 `Endpoint`，与 `provideAgent`
  这类域装配区分开）。上游组里没有实现类，判据按**导出名**认它（`provideLlmEndpoint` → `llm.endpoint.ts`）。
  不要另起 `-remote.provide.ts`：那只是把「把这条端点交给宿主」这一个动作切成两半。

**一个 remote 组 = 五件套**（上游有 controller 的组与自研组**同一个结构**，只差 descriptor 的来源）：

| # | 文件 | 上游已有 controller 的组 | 自研组（上游没有） |
| --- | --- | --- | --- |
| ① | `src/contract/<组>.contract.ts` | **服务契约**：`@Injectable({ name })` 抽象类（DI 令牌） | 同左 |
| ② | `src/<组>.service.ts`（包根接线） | `extends fromCordis(服务契约, 上游类)` + `mount` | `extends 服务契约` + 自己实现方法 |
| ③ | `src/endpoint/<组>.endpoint.ts` | **API 契约**：`@RemoteGroup({ name })` + 方法面 + 覆盖守卫 | `@RemoteGroup({ name })` + 方法面（没有可对的上游） |
| ④ | `src/server/<组>.endpoint.ts` | 装配 + 把端点交给 remote：`provide<组>Endpoint = provide([接线行, remoteDescriptor(() => import("上游/remote"))])` | `@RemoteGroup() class <组>EndpointDefault extends <组>Endpoint` + `registerRemoteGroup`，并导出同样的 `provide<组>Endpoint` |
| ⑤ | `src/ui/<组>.endpoint.client.ts` | `extends API 契约` + `$mount(上游 TYPERT_REMOTE)` | `extends API 契约` + `$mount(remoteDescriptorsOf(<组>Endpoint))` |

- **两个契约不是同一个东西**：`contract/` 里那个是**服务令牌**（`inject(<服务契约>)` 拿实例），`endpoint/`
  里那个是**RPC 组**（wire 上的 `<组>`）。两个常常同名（`Llm` / `LlmEndpoint`），**`fromCordis` 的第一个参数
  永远是服务契约**，API 契约不参与接线——它只服务远程调用面（客户端 `extends` 它、`groupNameOf` 读它）。
- **`remoteDescriptor` 的 `load` 可以回对象**：`mountRemotes` 只读 `default` 或它本身的 `descriptors`
  （`api-remotes/mount.ts`），所以自研组把 `remoteDescriptorsOf(<组>Endpoint)` 包一层即可。
- **宿主侧的登记另有其人**：`typert.remotes.register(<上游 REMOTE>)` 与上面这条多值令牌**不是同一个机制**
  （前者给 gateway 的严格校验与 `MuxServer` 判流式；后者给浏览器 `$mount`）。流式端点必须登记，
  纯 unary 的组可以只走 gateway 的 SRC 扫描（`llm` 就是这么收口的，判据见 `dsh-agent` 的
  `__tests__/llm-endpoint-invoke.spec.ts`）。

判据与反证：

- 规则在 `src/audit/endpoint-file-names.ts`，命令是 `devkit audit` 的第 6 条全仓扫描；
- 认「远程类」三种形态：带 `@RemoteGroup` / `@RemoteClient` 的、`extends` 到某个组契约的（宿主实现可以
  只靠继承拿组名，`SettingEndpointDefault` 就是这样），以及它们所在的三个面；
- **组名解析不出来也红**（没 `extends` 契约的实现类注册时就会抛，这里在审计期报出来）；
- 反证：`src/audit/__tests__/endpoint-file-names.spec.ts` 造一个 `foo-endpoint.service.ts`（内容完全合规）→
  红，并报出该叫 `commands.endpoint.ts`；真机验证过一次同样红。

## 接缝

- **清单写回**（`src/build/package-exports.ts`）：`writeBuildManifest` 直接吃「入口 → 产物文件」
  的表（`entries` / `artifacts` / `clientEntry` / `bin` / `bundle.rows`），用例在临时目录里造一份最小
  `package.json` 喂给它，不跑真构建；判据落在 `src/build/__tests__/package-exports.spec.ts`——
  **产物齐没齐**与 `private` 分档是它的分支，`DEEPSEEK_HARNESS_VERSION` 由用例临时给。
- **patch 的表达式节点**（`src/build/patch-expr.ts`）：`jsExpr` 只剥函数源码外壳、不求值；`renderPatch` 认
  `{ __jsExpr }` 并写 `!!js <表达式>`（嵌在对象 / 数组里也照写），静态值仍是一行 JSON。判据到「产物里出现
  `!!js`、且不出现 `!js`」为止——**求值**是上游 Loader 的事，本层不 import 上游（见 `devpackages/AGENTS.md`
  红线①）。要复核求值就按路径读上游：`vendor/deepseek-harness/vendor/include/src/index.ts` 的
  `parseEntryYaml` + `vendor/deepseek-harness/vendor/loader/src/config/utils.ts` 的 `interpolate`，
  ctx 给 `{ dshHomePath }`（上游 app-boot 就是这么提供的），换一个 `DSH_HOME` 再看结果。
- **入口推导**（`src/build/compile.ts` 的 `planOf`）：用例在临时目录里造包（写 `exports`、
  `src/dsh-bundle.ts` 与 `bin`），断言推导出的 `entries` / `client` / `bundleSource`，不跑 rolldown
  （`src/build/__tests__/plan.spec.ts`）。
- **client 打包**（`src/build/cordis-client.ts`）：真跑 rolldown，产物在 js 运行时里执行一遍再看注入的
  `<style>` 与 class 映射；这一层用 happy-dom，靠**文件名**选环境（`src/build/__tests__/css.spec.dom.ts`，
  不写 `// @vitest-environment` 文件头——环境由 `vitest.config.ts` 的 projects 按后缀分）。
- **样式与资产**（`src/build/css.ts` / `src/build/assets.ts`）：`url()` 的处理用 `@supports` 内层 + `mask` 简写
  的样式文本钉住（正则最容易漏的形状）；资产两条策略各一条用例。
- **转译器注入的 helper**（`src/build/compile.ts` 的 `INJECTED_RUNTIME` / `hostBuildOptions`）：真跑一次
  rolldown 打一份带 legacy 装饰器的 fixture，再用**干净环境的 node 子进程**加载产物。两处坑：fixture 得自带
  `tsconfig.json`（legacy 开关只在 tsconfig 里，`target/**` 被根 tsconfig 排除，别在那儿建）；子进程不能继承
  vitest 的 `NODE_PATH`（指进 `.pnpm/node_modules`，那份 `@oxc-project/runtime` 会让「装不到」判不出来）与
  `NODE_OPTIONS`。对照组（同一注入被外置）必须报 `Cannot find package`——它是上面那条的分母，删了等于没判。
- **上游装配差集**（`src/audit/assembly-rows.ts`）：抽行、能力名、三份差集各有用例（`assembly-rows.spec.ts`）；
  判据 D 的表在 `rules.ts`（`declaration.spec.ts` 钉住四条反证：测试随手 import / 生产用 devDep / 声明齐全 /
  `import type` 也算）。
- **审计规则**（`src/audit/rules.ts`）：面边界、声明未用、上游包唯一化、扩展边界、面入口（A2）/ 端点面闭包（A）/
  契约面值边（B）各一组用例；remote 声明另有 `remote-claims.spec.ts`。汇总器对空输入退出 1。
  A / A2 / B 三条是**零容忍、命中全列**的：用例断言子进程以非 0 退出、stderr 每处命中一行 `✗` 带
  `文件:行` 与 import 原文、且**JSON 事实照出**（汇总器拿得到本包报告）——**没有豁免表、没有数字基线**，
  别把「第一处就退」「计数」「基线」加回来。
- **与上游名单对齐**（`src/build/__tests__/client-inline-safe.spec.ts`）：直接读
  `vendor/deepseek-harness/packages/client/tsdown.client.ts` 的 `INLINE_SAFE` 逐项比对。路径按文件位置
  解析，不依赖 cwd；**上游换形状时这条会红**，那是信号，不是噪声。
- **双断言（`as unknown as`）不在 audit 里**：由 lint 规则 `typescript/no-unsafe-type-assertion` 守
  （`.oxlintrc.json` 的 error），`just lint` 是唯一入口；`just audit` 不再计数、也没有基线。
  别再把它做成 audit 的一条判据（`rules.ts` 里已经没有这类基线了）。

## 不许

- 不为过验收放宽断言（跳过用例、缩覆盖、改断言迁就实现）。`package-exports` 那条「产物没齐就不写」的
  用例删掉，等于把「清单写一半」放回来。
- 不在用例里手写一份"期望的清单"再喂回生成器：断言对着**行为**（产物齐了写什么、不齐写不写），不对着实现。