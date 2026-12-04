# 如何验证

「验证过」= 有**最小充分**的证据，并且贴出真实输出。命令入口在根 [`justfile`](../../justfile)（`just --list`），
版本见 [`mise.toml`](../../mise.toml)。判据不够时补证据，不靠"应该没问题"。

## 证据矩阵

按改动落在哪选证据，够用就好——不要反射式跑全量。

**门禁 = 包级 vitest + `just audit` + `just lint` + `just build`**；组装起来能不能跑，用 `just custom build` 与清单评审看，**`apps/*` 不设测试门禁**（判据下沉到能力层与扩展包的 `__tests__`）。

| 改动                        | 至少跑                                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 单包源码                    | `pnpm exec vitest run packages/<family>/<pkg>/src`；接缝见该包 `.agents/standards/`                                  |
| 跨包契约 / 公共类型面       | 涉及包的测试 + `just test`                                                                                           |
| 面边界 / 依赖清单           | `just audit`（逐包跑、根上汇总；`--write` 删未用依赖）                                                               |
| 浏览器半（client 渲染）     | 该包 ui 面的 `__tests__`；整装渲染不是门禁，见[真装配与端到端](./how-to-e2e.md)                                      |
| 装配清单 / 组装（`apps/*`） | `just custom build`（能构建）+ 清单可读性（评审）；apps 不设测试门禁                                                 |
| 构建 / 出口 / 发布产物      | `just build`                                                                                                         |
| 类型与规则                  | `just lint`                                                                                                          |
| 文档与记录                  | 相对链接可达；行内代码里的路径存在（`grep` 或 `ls` 一次）                                                            |
| vendor 上游（同步 / patch） | `just test` + `just lint` + `just build`；同步步骤见 [zephyr-upstream-sync](../skills/zephyr-upstream-sync/SKILL.md) |

## 装配期错误：能在装配前静态算的，不要留到装配期

装配期才暴露的错误（重复注册 / 缺提供者 / 顺序错）**不需要 boot** 就能验：boot 慢、要 DOM、要 socket，
而「跑不起来」时它恰好是最先被跳过的那一步——于是测试全绿、dev 崩。

| 要抓的错                                     | 静态算法                                | 已有判据                                                                                                                                           |
| -------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 同名重复注册（`provide` 严格，第二次直接抛） | 算每个条目会 `provide` 的服务名，查重复 | [`apps/zephyr-custom/src/client/__tests__/assembly-duplicates.spec.ts`](../../apps/zephyr-custom/src/client/__tests__/assembly-duplicates.spec.ts) |
| 清单缺提供者（依赖了没装的行）               | 算 `inject` 面 × 清单里提供的名字，求差 | `mountBundleAlone`（`@morlay/zephyr-app/testing`）                                                                                                 |
| 形状能不能被两套接受                         | 拿**真**上游实现跑一次挂载/调用         | [`remote-descriptor-portability.spec.ts`](../../packages/zephyr/zephyr-app/src/__tests__/remote-descriptor-portability.spec.ts)                    |

算名字时要跳过两类条目（否则假红）：多值令牌；`InjectionToken` 造的纯令牌（`meta.value === true`）——
后者是 `fromCordis(...)` 适配行，服务由上游插件按自己的名字发布，装配器不 `provide`（清单里二十多行都叫 `upstream`）。

## 测试落点

- **位置**：判据住在被测包——`packages/<family>/<pkg>/src/__tests__/`；浏览器半的用例住 ui 面各目录的
  `__tests__/`（框架 zephyr-app 的 client 面另有自己的 `__tests__`）。**判据只下沉到能力层与扩展包**：
  `apps/*` 里没有必须绿的用例，那里的 spec 是自检（`just test` 会按收集规则收到，但它不是门禁）。
  收集规则在 [`vitest.config.ts`](../../vitest.config.ts)：两层 project——`*.spec.dom.ts` / `*.spec.dom.tsx`
  走 `ui`（`happy-dom`），其余 `*.spec.ts` 走 `node`；排除 `node_modules` / `target` / `.scratch`。
- **单测等待上限 3s**：`testTimeout: 3000`（同上）。要更长预算的用例显式给 `{ timeout }`——那是承认成本，
  不是放宽断言（跨域装配的包内用例给 180s 一类的显式预算，见能力层规范）。
- **分批改动的完成判据是「红/绿的数量与预期一致」**，不是「改完看起来对」。数量对不上就说明有隐藏依赖
  （共用 fixture、站点之间互相影响、或某站点还有别的断言用到同一个变量）。
  真实例子（`session-rdb` 的 `endpoint.spec.ts` 口径迁移，`errorCodeOf` → `failureCodeOf`）：

  | 批次                           | 做完后的预期                                     | 实测                                                     |
  | ------------------------------ | ------------------------------------------------ | -------------------------------------------------------- |
  | 换共享 helper（不动站点）      | `valueOf` 12 处零报错、`errorCodeOf` 11 处编译错 | 11 ✔（这次先测出**真实站点数是 11，不是先前估的 7/14**） |
  | 回卷 3 站点（edit ×2 + retry） | 剩 8 红                                          | 8 ✔（切分成立，粒度定在 3 站点/轮）                      |
  | 回卷 4 站点                    | 剩 4 红                                          | 未走完（会话结束，已回退）                               |

  这条的价值在于：**「红的数量对了」比「改动看起来对」有力**——它证明「预期」与「实际」一致；
  而每次估算修正（19 → 14 → 11）都出在「连带编辑」（改一处牵动它周围的 1-2 行），所以**估 N 处改动要先问「每处会不会牵动上下文」**。

- **契约面不允许「两种形态并存」**（`T | Wrapped<T>`，如本仓出现过的 `Reply<T> = T | RemoteResultWire<T>`）：
  消费方被迫运行时判别（`if ('ok' in x)`），而**类型层不再保护任何一侧**——它把「不确定」写进了类型。
  这比「宿主多包一层」（字段读 `undefined`）与「漏声明 `parameters`」（真机 `arguments-invalid`）更难查：
  前两种是**错的实现**，这一种是**把错误编码成了合法**。要么裸值、要么包装，一处定死。
- **判据旁边写明「退化形态」**：把失败时会断言到什么写进注释（例：整份 args 当请求时这里会是
  `sessionId: { sessionId, path }`、`path: <signal>`）——比「此处勿改」有用，它让下一个人**看见**失败长什么样。
- **删/改断言必须写清为什么**：「测试替 bug 背书」的另一半。删掉一条断言要说明它固化的旧口径是什么、为什么不再成立；
  改一条断言要说明新判据守的是什么。例：`permission-presets-wire` 删掉 `body.result.value.ok === true`（它钉的是双包），
  另一条「换人答」原判据「双层形状必须消失」在双包消失后失去意义，改为「有人认领且回一份目录」。
- **剥包装后必须补**运行时**判据**：失败路径断言**抛异常** + `expect(result).not.toHaveProperty("ok")`。
  只断言返回值的判据抓不到双包——`{ ok, value }` 一样满足 `expect(value).toBeDefined()`；而包一层之后
  失败**不再抛异常**，`not.toHaveProperty("ok")` 当场红。这是双包的克星（`skills` / `job` 都用这条）。
- **端点契约的判据是两层**：类型形状 + **wire 名字**，两者抓的不是一类东西。
  - 类型形状：`AssertWireFace`（形参与返回**双向**）——抓宽化、收窄、缺端点；**抓不到参数名字**
    （`agentId` 与 `request` 在类型层都是 `string`）；
  - wire 名字：descriptor 与网关校验的那张表**逐字比**（本仓 `terminal-endpoint-wire.spec.ts` 对上游
    `TYPERT.invocations`）——`terminal/environment` 真机那条 `missing "agentId"; unexpected "request"`、
    `commands` 那轮的 `_request` vs `request`，都是**名字**问题，只有这一层能抓。
    两层都要写；只写一层就会留下今天反复踩的那个角。
- **每条判据要说清它「咬住哪个错误」**：加了一条判据 ≠ 多了一道防线。做法是把改动静默注掉（mutation），
  看**哪条红、哪条仍绿**——仍绿的那些只覆盖正常路径，不是这道错误的防线。
  例（`session/control` 帧形修复）：把 `accept()` 退回「按 `type` 判」后，`投影增量帧会更新 faceOf` 与
  「`seq` 递增连推两帧」**仍绿**（它们走正常标签），只有「同一帧两个消费方都要跟上」与
  「带 `changes` 的未知 `type` 也照常处理」红。**没有后两条，这个 bug 就还能回来。**
  交付时把这张「判据 × 错误」表贴出来，而不是只写「新增 N 条判据」。
- **处理一条协议前，先看对端怎么判，照它来**：按**字段**判 / 按**标签**判 / 根本不判——对端的宽容度就是
  你的下限。例：上游 `SessionManager.handleControlFrame` 不看帧的 `type`，只看「有没有 `changes`」；
  我们的 `Projections` 中继按 `type === 'projection'` 判，于是上游换个标签就**静默丢帧**，而且只在换版本后
  暴露。做法：按字段分流（有 `changes` 是增量、有 `value` 是基线），并且**不认识的帧只报警、不丢**——
  「按字段判 + 未知即 warn」比「按标签判 + 静默丢」高两个层级。
  判据形态（`sessions-binding.spec.ts` 第 ③ 条）：推一帧 `changes` 不变、`type` 换成别的名字 → 中继仍然落库。
- **两个消费方读同一个逻辑值：就「同一帧喂两边、看两边」**。这类 bug 的特征是**有时对有时不对**
  ——取决于用户看的是哪个界面，所以单看一处永远绿。例：`session/control` 的一帧同时喂
  `binding().session.projections`（上游会话行，`handleControlFrame` 不判 `type`）与 `Projections` 中继
  （我们自己的，判了 `type` 且只认旧帧形 `{key, value}`）；宿主发的是 `{ type: 'projection', changes }`，
  于是座位会动、中继不动——真机表现「切了没反应，刷新才好」。
  判据形态（`dsh-conversation` 的 `sessions-binding.spec.ts`）：① 同一帧到达后**两个读面都断言**；
  ② 连推两帧（`seq` 递增）→ 后者拿到最新值（吞帧的表现也是「有时对有时不对」）。
  排查时先数消费方：一条流被 `for await` 了几次（`subscriberCount` ≥ 2 才算两边都在）。
- **判据的装配必须包含出问题的那一层**：用 fake 替换掉被测层，测试就只证明 fake 的行为。
  `session-rdb` 的 44 个会话管理页用例全绿，而它的 `unwrap()` 只解一层 `RemoteResult`——因为那些用例
  的装配里没有真桥（fake 传输顶替），**双包在用例里根本不会发生**。判据要问自己一句：
  「这层如果坏了，我会红吗？」会不红，就得把真那一层装进来（真桥 / 真实例 / 真传输）。
- **改口径必须同时改固化旧口径的判据**：否则**测试会替 bug 背书**——`auth.spec.ts` 曾断言
  `{ ok: true, value: … }`，而宿主改回裸值后那条断言恰恰把双包 bug（`{ok, value:{ok, value}}`）钉住。
  做法：口径（裸值 / 包装 / 形参形状）一动，先 `rg` 旧口径的字面量（`{ ok: true`、`RemoteResultWire`、
  旧形参名…），有命中就是漏改的判据；再跑该包测试。
- **先问「被测函数读的是数据还是 DOM」**：读数据就不用渲染，读 DOM 才要。「需要真渲染」是最常见的
  降级理由——`split()` / `toggleFullscreen()` 这类读的是 store 里的对象（`mountedSurface()?.layout`），
  判据只要把**它真正读的那几个字段**造出来（`nodes[pane].host === 'dock'`、`expanded`、`mounted`），
  不需要起 dockkit / React。降级到「接线级 spy」之前先读一遍被测函数体，确认它到底碰了什么。
- **查状态泄漏：把探针挪到「谁都没动之前」**：先打印被测对象在**第一次调用任何方法前**的状态。差异若出现在那一步，
  归因就只剩「创建时就带着别人的状态」一种——不用再猜模块级缓存、替身共享、类上挂实例。
  本次右栏：`before-open={}` vs `before-open={…上次的 layout…}`，差异在「谁都没动之前」就出现，于是直接收敛到
  localStorage 持久化（key 只含 `sessionId`、没有窗口维度），省掉了继续猜的三条岔路。
  配套：**隔离靠「换输入」不靠「清全局状态」**——每个 spec 用自己的 `sessionId` 前缀，别 `localStorage.clear()`
  （清全局会把别人的状态一起清掉，还掩盖它们的问题）。
- **结论级判据必须带对照组**：只验 `rule=false → undefined` 分不清「规则挡住了」还是「本来就返回
  undefined」。两个方向都要，且**对照组与被测组只差那一个变量**——同一次装配里换会话/换输入，
  不要换装配（实测：同一用例连开两次 `bootstrapApplication`，第二次的链路会早退，`undefined` 就成了假绿）。
- **弱证据不能替代强判据**：两次教训都出在这里，写法记一下——
  - 「`rg` 零命中」**不是**「没有消费方」：上游内部调用链靠类型与运行时连接，静态文本搜不到。
    `session` 组就据此漏掉过 5 个端点（`observeEvent` / `observeProjections` / `observeState` / `state` / `wait`）。
    判据是「**上游 wire 面里有的端点，我们全都要有**」，不是「我们搜到的调用点都要有」。
  - 「`implements` 通过」**不是**「对齐了」：形参在参数位置是逆变的，放宽永远合法（`readonly unknown[]`
    收得下 `readonly Attachment[]`）。wire 面的判据是形参与返回**双向**可赋值（`AssertWireFace`）。
  - 「那个符号没导出」**不是**「那个能力没有入口」：`session-rdb` 的撤回要给子会话写持久草稿，看到
    `CONVERSATION_STORE_KEY` 没 export 就自己拼了键与 state 形状（还立了一条债）。真相是上游的**写入口**
    是另一个东西——`createConversationStore().create(sessionId).actions.setDraft(text)`，键由它自己拼、
    `view` 也由它自己保住。判据是「**这个行为的官方入口**有没有」，不是「这个符号能不能 import」；
    查法是读那个符号所在模块的导出面与**调用方**，而不是读常量本身的可见性。
    三条都是同一类错误：用一个更容易过的东西冒充真正的判据。
- **等条件，不等时间**：渲染 / 装配类断言用 `vi.waitFor(条件, { timeout })`，不写
  `await new Promise((r) => setTimeout(r, 50))` 等状态。唯一允许的定时器是 `dispose` 的兜底
  （`Promise.race` 里 10s 收尾），它不是断言。
- **fake timers 只伪造得了 JS 的时间**：`setTimeout` 重试 / 防抖 / 轮询可以用 `vi.useFakeTimers()` + `advanceTimersByTime`；
  **真 IO、内核锁等待（sqlite 的 `SQLITE_BUSY` / `busy_timeout`）、跨进程等待一律不能**——`advanceTimersByTime`
  与内核的重试毫无关系，用了只会让用例「看起来在等、其实什么都没测」。这类判据的形态是**「等到结果 + 证明等过」**：
  `expect(result.ok).toBe(true)` + `expect(result.waitedMs).toBeGreaterThan(0)`，**不写具体时长**——
  `>= 400` 那种数把「holder 持锁 800ms 减抖动」写成了契约，负载一抖就红（实测 391 vs 400）。
- **测试分两层，环境由文件名声明**：需要 DOM 的用 `*.spec.dom.ts`（渲 React 组件的用 `*.spec.dom.tsx`），
  其余 `*.spec.ts` 走 node。**不写 `// @vitest-environment` 文件头**，也不靠目录或裸 `.tsx` 推断——
  环境由 `vitest.config.ts` 的 project 按文件名给。`cleanup` 由该包 `test` 的 auto fixture 负责（见下一节）。
- **严禁 vitest 的老旧钩子**：`beforeAll` / `afterAll` / `beforeEach` / `afterEach` 一律不许出现在 spec 里，
  也不许模块级可变状态（`let root`、`const apps = []`）。环境准备与清理一律做成 fixture：
  - 每个测试都要的那份 → 包级 `test` 上 `test.extend` 一个 `{ auto: true }` 的 fixture（`cleanup`、
    `vi.unstubAllEnvs`、关 server 都是这一类），**import 哪份 `test` 就带哪份清理**，从 import 行读得出来；
  - 每个测试配置不同的那份 → 普通 fixture，spec 签名里 `async ({ appEnv }) =>` 显式取；
  - 文件级共享装配 → 测试内 `await bootTwoSided(...)`（自动 `dispose`），不再 `beforeAll` 起一次。
    **不用全局 `setupFiles`**：那与 `beforeAll` 是同一类隐式状态。也不用配置项替代（`unstubEnvs` 等），
    恢复逻辑归 fixture。
- **测试入口只有一个**：spec 从 `@morlay/zephyr/testing`（或包级扩展的那份 `test`）取 `describe` / `test` / `expect`，
  不直接 `import ... from "vitest"`。
- **测试辅助只有两种形态，都在 testing 面**：
  - **fixture**：`@morlay/zephyr-app/testing` 的 `appEnv`（指向临时目录的 `AppEnv` 替身，结束自动删）；
    包级 `test` 上的 `auto: true` fixture（清理类）；
  - **装配函数**：`bootTwoSided({ createHost, createClient? })`（自动 `dispose`）、`clientWithTransport`、
    `hostInvokerOf`、`LocalRemote`。
    跨包复用的替身跟着域走，不造第二份。
- **判「域行为」的进包，「组合」不靠 `apps` 用例**：端点的入参/返回值、域内装配用本包的最小清单；
  「这份清单组合起来对不对」（替换面唯一、模型面、位置台账）由 `just custom build` 加清单评审看，
  不再要求 `apps` 里写用例。
- **测试描述行为，不描述实现**：行为变更必须连同测试一起改；只经公开使用面断言（包出口 + 契约令牌），
  越过接口去测说明接口形状不对（见[写代码守什么](./how-to-write.md)）。

## 环境依赖的用例

- **必须门控，且门控有原因**：默认套件里 `skip`、不给假绿；触发方式写在该包 `.agents/standards/`。
  当前两处：

  | 用例                                                                                   | 门控                                                  | 没满足时          |
  | -------------------------------------------------------------------------------------- | ----------------------------------------------------- | ----------------- |
  | [zephyr-rdb 的 pg 用法用例](../../packages/zephyr/zephyr-rdb/src/__tests__/pg.spec.ts) | `TEST_PG_URL`（CI 的 `check` job 注入）               | `describe.skipIf` |
  | 会话状态类用例（`DSH_HOME`）                                                           | 用 `appEnv` 夹具（`createTestingAppEnv`）指到 `.tmp/` | 不依赖本机数据    |

- **真机行为另开一条门控，但没有默认 spec**：要验时新写一条 `*.e2e.spec.ts` 并自带门控
  （`TEST_SEATBELT` + macOS + `sandbox-exec` 探针；当前仓库里没有这样的用例），属人工门、不是门禁。内核 / 平台差异
  （Seatbelt、bwrap、Landlock）在默认套件里只测「我们生成了什么」（假执行器记录 argv），真机是否照做
  放在那条门控里。判据：同一行为的参数断言与内核断言是两条用例。
- **起本地 Postgres**：`just -f packages/zephyr/zephyr-rdb/tool/pg/justfile test`（先起 compose，宿主端口
  25433）。日常验证不跑它：它绑端口、起容器，会被机器上其它进程挡住。
- **固定端口要写 `PORT=0`**：包内用例需要起宿主时由内核给端口，不占固定端口。

## 交付与发布

- **发布线（集合、形态、版本、通道、验收）的 home 是[设计 npm 发布线](../designs/20261118-npm发布线.md)**；这里只写验证入口。
- **三条通道**：GitHub Packages 只走 CI——[`.github/workflows/release.yml`](../../.github/workflows/release.yml) 在
  `main` / `next` 推送时自动发未发布的新版本；npmjs 只经本地 `just publish-npm`（[ADR-npmjs 发布走本地命令](../adrs/20261118-npmjs发布走本地命令.md)）。其他形式的 `pnpm publish` 一律禁止。
- **本地模拟 registry 是默认地址**：`just publish-npm` 不带 `--registry` 时发到
  [`tool/npr`](../../tool/npr/README.md) 的 verdaccio（`http://127.0.0.1:7677/`）——手滑跑一条只会发到本机。
  **真发 npmjs 必须显式写地址**：`just publish-npm --registry https://registry.npmjs.org/`。
  演练：`docker compose -f tool/npr/compose.yml up -d` → `just publish-npm --dry-run` → `just publish-npm`；
  同名同版本换内容用 `--force-republish`（`unpublish --force` 再 `publish`，只对 loopback registry 开放，
  真 registry 上那是真删除）。
- **registry 由 scope 映射兜底**：[`pnpm-workspace.yaml`](../../pnpm-workspace.yaml) 的 `registries` 把
  `@morlay` 指向本地；scope 级映射会盖掉命令行 `--registry`，所以 `publish.ts` 逐次用
  `--config.@morlay:registry=<url>` 覆盖。加通道或换地址时先确认这一条没被绕过。
- **发布前先构建**：`just build`（清单、产物与声明树都在这一步；声明树不由人工先跑 `just dts`）；
  每个发布包的 `prepublishOnly` 也会在 `pnpm publish` 前再跑一次 `devkit build`，不会发出旧产物；
  发布顺序由 pnpm 按 workspace 的依赖图排（串行），不用人工指定先后。
  `just publish-npm --dry-run` 先看包名、版本与 dist-tag。
- **发布前验收的 registry**：`just verify-release` 的真装默认从本地模拟 registry 解析依赖（判据 9）；
  真发 npmjs 前用 `just verify-release --registry https://registry.npmjs.org/` 再验一次。
- **`check` job 是唯一的质量门**：`just prepare` → `just lint` → `just test`（注入 `TEST_PG_URL`）→
  `just build`。这四条与本地判据同一套命令。
- **dist-tag 随版本号走**：稳定版 → `latest`；`-alpha.*` → `alpha`；其余预发布 → `next`；预发布绝不落 `latest`。
- **bump 前确认版本号没被占用**：撞上已占用的号时表现为「提交了、包没更新」——改版本前先
  `pnpm view <pkg>@<新版本> version` 确认，或跳到未占用的号段。
- **`@local/*` 不发布**：`devpackages/**` 全部 `private`，构建时内联进产物，发布清单里不出现它们。

## 失败怎么处理

- 相关检查失败就停下修掉，或说清阻塞点；不要推着「CI 可能会过」往下走。
- 像环境问题的，先证明：记下确切命令、失败用例、平台差异，再判断是环境还是回归。
- 不要为了过验收放宽检查（降阈值、跳过用例、缩覆盖），也不要改断言迁就实现。
- **调试探针当轮删掉**：页面里的 `console.debug`、入口里的验证调用、只为这次验证加的临时代码，改动完成即删。
  判据：`git diff` 里没有「只为这一次验证」的代码。
- **日常验证不起真服务**：`just custom dev` / `preview` 绑端口、装依赖，卡住的是验证本身。装配链回归用
  `just custom build` 的产物与各包行为用例覆盖。

## mock 的边界：该层用真实现，只 mock 它外面的 I/O

| 该 mock                                                       | 不该 mock                                                                     |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 外部 I/O：网络帧（`mockTransport`）、文件系统、时钟、付费端点 | **内部协议**：上游组件入参、渲染器契约、scope 适配器语义、组件的 hook context |

**mock 内部协议的代价**：每漏一个隐含要求就换一种崩法，而崩法会越来越离奇。
真实案例（2026-11-26 右栏端到端夹具）：为了不启真 `sessions`，手写了 fake adapter 的 `retain` / `binding` / `bindingSource` / `renderArea` / `current`；
连改三版，崩法从 `useSessions is not a function` → `useTabInfo is not a function` → `Invalid value used as weak map key`——
每一版都在补上一个隐含要求，第三次就该止损：**改用真实现（`provideSessionShell()`）+ 只 mock wire 帧**。

判据：

- 夹具里出现「手写的协议对象」（adapter / registry / reference 的替身）时，先问「能不能用真实现 + mock 它外面的 I/O」；
- 判据要落在**出问题的那一层**：测「切会话后 UI 更新」，就装配真 session 行，而不是伪造 adapter；
- 同一个夹具为了不红而改 **两次以上**，说明问题不在夹具。

### 判据只能排除「明显不是」，不能确认「是」

写形状判据（`isX(value): value is X`）时的唯一安全方向：**`typeof` / `instanceof` 用来排除明显不是，不用来确认是**。

反例（都是真事，同一次重构里出现两次）：

| 判据 | 面对的对象 | 后果 |
| --- | --- | --- |
| `typeof config === "object" && config !== null` | schemastery 的 `Schema` 是**可调用的函数** | `@Setting({ config })` 的两条行从不注册 → 设置页里两家 LLM provider 永远不出现 |
| `typeof value === "object"` | 同上（schema 节点是函数） | 判不过就当「没有活 schema」→ **密钥原样下发**（`value`/`base`/`user` 里出现真值） |

正确形态：

- 先问「这个值**真正要提供的能力**是什么」，判据落在那上面（例如 schemastery `Schema` 判 `typeof toJSON === "function"`）；
- 拿不准时**不要静默降级**——给了 schema 却喂不动上游 `walk` 就抛错，绝不「判不过就当没有」；
- 代理（cordis `ctx`）、`abstract` 契约类、可调用对象都会骗过 `typeof`/`instanceof`：判成员前先 `rg` 它在源码里**怎么被赋值/提供**。

### 跨域改动要跑受影响包的全量

改了 A 域而被测方在 B 域时，**只跑 A 自己的用例等于没跑**。上面那条 `isSettingOptions` 回归只有 `dsh-agent` 的 `llm-providers.spec.ts` 能抓到——`dsh-setting` 自己的 39 条用例全绿。

判据：跨域改动的最小验证集 = **改动包 + 每个消费方包的套件**；写不出消费方列表，就说明这次跨域改动的边界还没想清楚。

### 禁止「实现整个契约的替身」

**禁止 `class FakeX implements X` / `class FakeX extends X` 形式的替身**（伪造整个契约）。它和上表不是一回事：
它替的是**被测方自己**，不是它外面的 I/O——所以被测契约的语义一次都不会执行，红了也定位不到关键问题。

判据：**被测契约的语义（分派 / 包装 / 生命周期）在测试里有没有真的跑过**——没有，就是伪造。

正确形态是**真实现 + 只换它外面的 I/O**：

| 想替的东西                             | 该怎么做                                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `Remote` 的 wire（`session/list`、帧） | 真 `RemoteDefault` + `useTransport(mockTransport(handlers, streams))`（`useTransport` 是契约**已有**方法，不是为测试造的接缝） |
| 目录面 / 组件 / adapter                | 用真实现（`provideSessionsStore()` / 真上游行），把需要控制的**帧**放到 mock 宿主那一端                                        |

**换装时机**：`useTransport` 必须在**消费方激活之前**（清单顺序 = 激活顺序）。事后换会先建真 socket
（`[remote] mux 建连`），且首个请求已走错路径。
本仓的形态是 [`mock-host.ts`](../../packages/zephyr/zephyr-app/src/testing/mock-host.ts) 里的那一对（`MockHost` +
`MockHostTransport`）：后者的 `onInit` 里 `this.remote.useTransport(mockTransport(host.handlers, host.streams))`，排在消费方之前即可。

**白名单（接缝外侧的契约替身）**：`class FakeX extends X` 里只有**真正的外部 I/O** 可以留，其余一律按上面的判据清掉。

| 替身                                            | 判断      | 理由                                                                |
| ----------------------------------------------- | --------- | ------------------------------------------------------------------- |
| `class FakeConnection extends ClientConnection` | ✅ 白名单 | **socket 层**：真做要真服务端；换代由用例推进（`bump()`）           |
| `class FakeCommandRunner extends CommandRunner` | ✅ 白名单 | **执行外部进程**：真做要真宿主                                      |
| `class FakeEnv extends AppEnv`                  | ✅ 白名单 | **数据根**（外部资源）：真做就是用户机器上的目录                    |
| `class FakeLocale extends Locale`               | ❌ 不许   | **框架契约**：`bind` / `register` 里有字典合并与 `t` 插值           |
| `class FakeSessions extends SessionController`  | ❌ 不许   | **本域契约**：目录 / `binding` / `scope` 的语义全在被替掉的那一半里 |

**两个判定词（白名单里也常见，别把这两个词混了）**：

- **内存实现**：逐成员给出与真实现**等价**的行为，只换存储（`FakeWorkspaceRegistry` 的 `create`/`get`/`list`、
  `FakeConnection` 的 `bump()`、`FakeScope` 的 revision 栅栏）——语义真的跑过，**可以留**；
- **扩展点实例**：`@Injectable({ multi: true })` 这类**注册方**的实现（`FakeGuard extends IdleGuard`、
  `FakeCommand extends Command`）——它本身就是「某个域」，不是替被测语义，**可以留**；
- 反例 **短路**：`FakeCatalog.list()` 硬编码、`FakeSkill.get` 恒空、`FakePolicy.registerWritableRoot` 空操作，
  以及 `FakeAttachmentStore.fileHostPath` 恒 `undefined`——语义没跑过，**必须改**。

**命名**：内存实现用 `*InMemory`（`ConfigFormInMemory`、`WorkspaceRegistryInMemory`），`Fake*` 只留给
「边界外的一次性替身」（`FakeConnection` / `FakeEnv` / `FakeLlmAdapter`）。`Fake*` 这个名字在暗示「假的」，
而内存实现是**真的**——名字错了，下一个人就判错。

**一条判据统住全部**：替身站在**进程 / 网络 / 文件系统这些边界之外**，而不是某个契约的**语义**里。
不是「这几个特例」——白名单只列已经裁定过的，遇到新的按这一条判，判完把结论加进表里。

`Locale` 的正确形态是**真 `LocaleDefault` + 喂字典**（字典是外部数据，那是正当的「换帧」）：
`ConfigFormsInMemory` + `...provideLocale()`（与 `provideTheme` / `provideLayout` 同档的出口；要整链就
`...provideClientChain(configure(ClientConnectionDefault, { origin }))` + `...provideTheme()`），需要文案时经真入口
`ctx.locale.register(ns, dict)` 喂。整链要 DOM（上游 shortcuts 读 `document`），那种 spec 的文件名必须是 `*.spec.dom.ts`。

**mock 的合法理由只有两类**：

1. **代价巨大**：真钱 / 真时间 / 真副作用（LLM 调用、写盘、时钟）；
2. **测试环境真的做不了**：浏览器原生 view、GPU、真实用户输入。

**「能做但嫌麻烦」不是理由**——那正是上面那种伪造。注意第 2 条在本仓很窄：`sessions-loop` / `session-list-live`
证明真 WebSocket + 真宿主栈在 node 里跑得动，所以 `mockTransport` 的正当性主要来自第 1 条（起真宿主栈的代价），
以及**它站在接缝外侧**（替的是 socket / 宿主那一端，不是 `Remote` 本身）。

**自查**：`rg -n "class Fake\w+ (implements|extends)"` ——命中处要么改成「真实现 + mock 外侧 I/O」，
要么在注释里写清「为什么这一类是外侧 I/O 且真做不了」。

## 测试环境与产品环境：不一致本身就是 bug 来源

**发现「测试里要特殊处理才能过」，先问「产品里怎么处理的」。**

「测试里怎么绕」是规避，「让测试环境对齐产品」是修——优先后者。绕不过去时，把「为什么不一致」写进注释。

今天「真机才炸」的那些都是环境不一致：`commands/execute`（替身掩盖了 `Remote` 的包装语义）、首拉时序（夹具顺序与真机不同）、
双包（fake 传输顶替让双层 `RemoteResult` 在用例里不会发生）、`localStorage` 泄漏（产品 `bootstrapClient` 先装 storage shim，
测试落在 happy-dom 的原生 `localStorage` 上、跨用例共享 → 右栏布局持久化跨装配泄漏）。

**「测试装不上产品那套」≠「测试不需要它」**，通常是测试环境缺 API：happy-dom 没有 `indexedDB`，所以
`installStorageShim()` 在测试里立刻返回 `{ installed: false, reason: "indexedDB 不可用" }`——正解是补一个**不落盘的同款**
（`installMemoryStorage()`），而不是让测试跑在原生 `localStorage` 上。

判据：

- 夹具里出现「为了让它过」的特殊处理（清全局状态、`skip`、手搓定时器、换替身）时，先答一句「产品里这一段是怎么做的」；
- 产品里有、测试里没有的能力（storage shim、真宿主栈、真 socket），优先**在测试里也装上**——它顺带就是那个能力的判据；
- 确认无法对齐时（浏览器原生 view、GPU），在夹具注释里写清缺的是哪个 API、产品里由谁提供。

## 第 0 层：确认你测的是新代码

**「改一次看不动」的排查第一步不是读逻辑，是重启 dev server（或重新构建）。** 今天的真机案例就是这么解决的：源码已含修复、逻辑也读对，但 dev server 的**模块图缓存**还拿着旧模块——重启之后两处界面同时正确。

四种形态的判据完全不同，**判错形态会得出相反结论**：

| 形态                                 | 代码从哪来                                                          | 判据                                                                                                                                                  |
| ------------------------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `just custom build` / 打包后的 app   | `packages/*/dist`                                                   | 比 `dist` 与源码的 mtime；`dist` 里读一眼实现（`rg '<函数名>' dist/*.mjs`）                                                                           |
| `just custom dev`（vite dev server） | **源码实时编译，`dist` 不参与**                                     | **改了框架层 / 跨包代码就先重启 dev server**；再不行硬刷新（浏览器缓存旧 chunk，`?v=<hash>` 不变）                                                    |
| 桌面端（`target/`）                  | 打包产物                                                            | 同第一行                                                                                                                                              |
| `apps/dsh` 容器（发布线）            | registry 上发布的那份，装进 `target/.dsh/profiles/web/node_modules` | 比 tarball 与容器内文件的 `sha256`：**装过一次 entrypoint 就不再重装**，容器会一直跑旧内容（命令见 [`apps/dsh/README.md`](../../apps/dsh/README.md)） |

**版本号不算判据**：本地 registry 允许同版本覆盖发布（`--force-republish`），新旧内容同名同版本（都叫 `0.2.0-alpha.0`）。**要比内容哈希，不要比版本号。**

排查顺序固定：**① 重启 dev server（或重新构建）→ ② 硬刷新 → ③ 容器/发布形态先比内容哈希 → ④ 才读逻辑**。
④ 之后的「读逻辑」也不是先读分支：**先按错误串定层**，见下一节的「排查顺序：错误串 → 层 → 逻辑」。

**踩过的四次**：

- `?v=40ed27ea` 404：dev 形态，hash 没变，浏览器拿的是缓存的旧 bundle（对应 ②）；
- 「选模型 UI 不动」：第一次判断拿 `dist/ui.mjs` 的 mtime 当证据——**机制说错了**（dev 根本不读 `dist`），但方向对了一半：真正的旧代码在 dev server 的模块图缓存里（对应 ①）；重启后两处界面同时正确；
- 同一次里「两处界面同时动/同时不动」这条结构判断是对的：它们共用同一个 `ModelDirectory`，所以症状一致就说明**不是某一个界面自己的订阅问题**；
- `session-mode` 在容器里报读不到 `mode`：源码和 `dist` 都是新的、registry 上的 tarball 也与本地构建**逐字节相同**，但容器跑的是上次 bootstrap 的快照（对应表格第 4 行）——**「发布了」不等于「容器装了」；entrypoint 只在缺包时重装。**

```sh
# 只有「产物形态」适用：产物比源码旧 = 你测的不是新代码
ls -l --time-style=+%H:%M packages/**/dist/*.mjs | head    # macOS: ls -lT
stat -f '%Sm %N' packages/<family>/<pkg>/dist/ui.mjs packages/<family>/<pkg>/src/<the-file>.ts
git log -1                                                 # HEAD 是不是你以为的那一版
```

**症状指纹**（先按组合定位层，比「UI 不更新」有用得多）：

| 改一次 | 重启 / 重新装配 | 指向                                                  |
| ------ | --------------- | ----------------------------------------------------- |
| 不动   | 对了            | **增量通道**：流没开 / 订阅没挂 / 帧形解析错 / 产物旧 |
| 不动   | 也不对          | **写入侧**：数据没写进去、键名不对                    |
| 对了   | 丢了            | **持久化**：落盘 / 预载 / 重放                        |

「改一次不动 + 重启对了」= **基线有效、增量无效**。基线来自装配期的一次拉取，增量来自长流；两者走不同代码路径，所以这个组合直接排除「数据没写进去」，把范围压到「流 / 订阅 / 帧形 / 产物」。

## 排查顺序：错误串 → 层 → 逻辑

「改一次没反应」查到最后常常发现：**错误信息里早就写了是哪一层**，只是被当成噪声跳过了。
这一节两件事：把错误串当地图读；把「判据真的验到了」证出来。

### 先读错误串：它是分层的坐标

本仓常见的三种串**各指向一层**，串认对了就不要跨层找：

| 错误串                                              | 指向哪一层                                               | 该问的问题                                     | 出处                                                                                                                                                                                                           |
| --------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[remote] …`                                        | **传输层**（socket / mux / 帧 / 重连退避）               | 连上了吗、帧发出去了吗、是不是在退避里         | `zephyr-app/src/client/remote/remote-transport.ts` 的 `console.debug("[remote] mux 建连 …")` 那一族                                                                                                            |
| `gateway/invoke-failed`                             | **端点执行层**（处理器抛了，或返回值不是 `Remote` 信封） | 这条端点在宿主上真装了吗、处理器自己抛了什么   | `zephyr-app/src/remote/remote-result.ts:41`（取不到 `code` 时的兜底码）                                                                                                                                        |
| `Cannot read properties of undefined (reading 'X')` | **数据形状层**（`X` 那个字段/对象根本不存在）            | `X` 应该由谁放进去、键名对不对、那份面登记了吗 | 仓里多次踩到：`reading 'aborted'`（调用方没传 `signal`，`remote/register.ts:67`）、`reading 'ok'`（返回值不是信封，`remote-result.ts:7`）、`reading 'catalog'`（面没登记，`client/remote/dynamic-face.ts:28`） |

**`reading 'X'` 是缺字段，不是逻辑错**：一天里出现过三次（`mode` / `active` / `aborted`），每一次的答案都是
「那份数据根本没被放进去」—— 投影里没注册那一项、调用方没传那个参数、装配面没登记那个面。
**别去读分支逻辑**，先问「`X` 由谁写入、写入时用的什么键」。

判据：看到 `reading 'X'` 时，第一步要能说出 `X` 的**写入点**（文件 + 行）；说不出来就说明这份数据在这套装配里
根本不存在——往装配 / 投影 / 调用参数那一侧找，不要往条件分支里找。

### 反向验证：先让判据红，再还原归零

**改完变绿不等于判据有牙**。只有「临时改回旧姿态 → 红在**正确的那条断言**上 → 还原 → 再绿」才算证过；
红在「跑不起来 / 装配报错」不算——那是写坏了，不是判据在验你要的那件事。

纪律（缺一条都会留下最隐蔽的残留）：

1. 临时改动处**必须带唯一标记**：`TEMP-REVERSE-CHECK`（一行注释就够）。**别用裸 `TEMP`** —— 本仓一次全仓
   `rg 'TEMP'` 就撞上 `DEFAULT_ATTEMPTS` / `ENV_TEMPLATE` / `ENOTEMPTY` 五处假命中，那种标记等于没有；
2. 还原后 `rg -n 'TEMP-REVERSE-CHECK' packages apps` 必须 **0**；
3. 把「反向验证临时改了什么」写进提交信息 —— 否则下一个人分不清那次红是证据还是故障。

实例：[`server-hmr.ts`](../../packages/zephyr/zephyr-dev/src/internal/server-hmr.ts) 的 `ServerHmr` 读 `MuxServer`
（判定见 [写代码守什么](./how-to-write.md) 的 `inject.optional` 一节）。临时把 `onInit(ctx)` 改成不存 ctx ＝ 旧姿态，
红在 **「传输层有在途调用时不许换树」**（`expected vi.fn() to not be called at all, but actually been called 1 times`），
而不是红在装配报错上。

反面是**假绿**（判据绿了但什么都没验，比红更坏：红会被修，假绿会被当成已覆盖）：来源与判法见
[写代码守什么](./how-to-write.md) 的 `inject.optional` 一节末尾（夹具太宽 / 等待太短，及其压掉的办法）。

```sh
# 反向验证的收尾判据（还原之后各跑一次）
rg -n 'TEMP-REVERSE-CHECK' packages apps     # 必须空（裸 TEMP 会撞 ATTEMPTS/ENV_TEMPLATE）
git diff                                     # 临时改动不许留在树里
```

## 破坏性命令：先说清删什么

**`rm -rf` 只对「能指出怎么重建」的东西用**；指不出来的，就不该被删。

| 东西                               | 能重建吗 | 怎么重建                         |
| ---------------------------------- | -------- | -------------------------------- |
| `node_modules` / `dist` / 各类缓存 | 能       | `just dep` / `just build` / 重装 |
| `*.sqlite` / 会话库 / 用户数据     | **不能** | 删了就是删了                     |

- **给命令的一方**：先说清「它会删掉什么、哪些不可重建」。说不出来就先停 —— 让对方 `ls -la` 一遍再给。
- **执行的一方**：`rm -rf` 前先 `ls -la` 那个目录；看见 `*.sqlite` / `*.db` / 用户数据就停下来问。
- **gitignore ≠ 可以删**：被忽略的往往是运行时产物，而运行时产物里有真数据（会话库就是）。

## 四层链路：从 200 到「界面变了」

跨端的一次写操作，到界面更新之间有四层。**每层都要能被单独排除**，否则「改了没反应」就只能猜。

```
① wire 通（请求 200）            ← 用户/日志已证，通常不是它
② 响应被消费 / 被使用            ← 可能：响应被忽略（那就必须另有通道），或读的是错的字段
③ 写进 state（键对不对）         ← 可能：key / providerId 一类的键名分叉
④ 订阅触发重渲染                ← 可能：流没开、换代没通知、订阅面身份不稳
```

查到的方法固定，且**从下游往上排除**：

1. **读消费链**：`rg -n '<端点名>'`，确认「谁调它、调完做了什么」。这一步经常直接给出结论——本仓的 `session/selectModel` 就属于「响应被设计成忽略」：上游 `ModelDirectory.select` 只用它判 `ok`，界面显示的值完全等 ③④ 的投影帧。**消费链里写着「响应不参与显示」时，② 当场排除。**
2. **真栈探针验 ③**：起真宿主（真 store / 真循环 / 真端点行），订阅宿主的变更源（`onEventChanged`），调一次写操作，打印变更载荷。**同时打印「订阅者数量」**——只看到自己那条 = 别人没挂上（两个注册表实例、或根本没人订阅）。
3. **真传输探针验 ④**：真 WebSocket + 真客户端行（`provideSessionsStore()` 这一层），推一帧真形状的增量，断言**界面读的那个面**变了。真 socket 能验到 mock 传输验不到的东西（换代、断线、重连）。
4. **四层全健康时，根因在「挂错对象」而不是「没通知」**：座位拿的是旧 `binding` / 旧 store，帧写进了新对象里。此时判据是「换一次对象（切会话 / 重连）之后还动不动」，而不是继续找丢帧。

**探针纪律**：探针写完就删（`git status` 必须干净），但它跑出来的输出要贴进结论——那是 ③④ 唯一的一手证据。

### 探针要打在消费方**自己持有的那个对象**上

「读错对象」是同一类错误的第三次了（前两次：读一个**派生值**当成源头、读一个**重新解析出来的新实例**当成界面持有的那个）。判据只有一句：

> **探针读的必须是「界面渲染时用的那个实例」，不是「重新查一次会拿到的实例」。**

典型反例（本仓真事）：`session/selectModel` 不更新时，探针写 `ctx.modelDirectories.directoryFor(sessionId).store.getSnapshot()`——但 `directoryFor` 每次都 `sessions.binding(id)` 重新解析、缓存 miss 就 **新建一份**（`vendor/deepseek-harness/packages/client/ui-model-selection/src/client/service.ts:72-L89`）。于是探针读到的是「活目录」，永远显示正确的值，而座位可能挂在一份已 `dispose()` 的旧目录上：`disposed = true` + 退订之后 `syncInputs()` **永久 no-op**——帧照来，座位永不动。**探针把要查的那个 bug 抹掉了。**

做法：

- 探针打在**消费方的注入面 / 构造点**（上面的例子就是座位 `inject` 工厂里那两行），并**打印对象身份**（或「每帧被调用次数」），否则你分不清「同一个对象变了」与「换了一个对象」；
- 同一件事要在**两侧各读一次**：消费方持有的实例 + 源头（这里是 `binding().session.projections.faceOf('modelSelection')`）。两侧读数不一致 = 挂错对象；一致而界面不动 = 订阅/渲染；一致且都变 = 源头没帧；
- 读数落表再决定修谁，别拿一次读数下结论。

**结论级判据**：停在「请求发了 / state 变了」的断言抓不到这一层。判据要写成「**渲染出来的选中项变了**」，并带对照组（选 A 显示 A、选 B 显示 B）。
