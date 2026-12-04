# zephyr 装配：怎么写

面向写能力包与适配行的人。框架内部的判据归 `src/__tests__/` 与 `src/compat/__tests__/`（见[如何验证](./how-to-verify.md)）；
接口定义见[设计 zephyr 的公开接口](../designs/20261104-zephyr-是-cordis-plugin-的语法糖.md)。

## 文件布局

能力包（`packages/<family>/<pkg>/src/`）按「契约 / 宿主 / 端点」分目录，一个类型一个文件：

```text
src/contract/<x>.contract.ts   契约：@Injectable() abstract class（令牌）
src/contract/events.ts         事件类（EventEmitter 的子类）
src/contract/index.ts          只转出本包契约
src/server/<x>.service.ts      实现：<X>Default（一个文件一个类型）
src/server/<domain>.provide.ts 域装配函数：provide([...]) → 域外只调 provideXxx()
src/endpoint/<组>.endpoint.ts  wire 契约（两端共用；按组名命名，见下）
src/index.ts                   包门面：只具名导出
```

- **契约与实现分开住**：契约在 `contract/`、实现在 `server/`；契约是令牌，实现只出现在 `provide([...])` 的清单里。
- **RPC 端点这三种文件按组名命名**：`src/endpoint/<组>.endpoint.ts`（契约）/ `src/server/<组>.endpoint.server.ts`（宿主实现）
  / `src/ui/<组>.endpoint.client.ts`（浏览器半）——`<组>` 是 `@RemoteGroup({ name })` 上那个串。类名照旧（`<X>Default`），
  变的只是文件名；不承载组的 `src/endpoint/` 文件（`session-id.ts` 这类共享词汇）保留原名。判据见
  [`devkit` 如何验证](../../../../../devpackages/devkit/.agents/standards/how-to-verify.md#④-端点三面的文件名按组名对齐)。
- **一个文件一个类型**：不把多个上游插件塞进同一个文件。
- **域装配函数是唯一装配面**：`export const provideXxx = provide([...])`，装配面只写 `...provideXxx(...features)`。

## Provider

```ts
@Injectable()
class SessionStoreDefault extends SessionStore implements OnInit, OnDispose {
  private readonly sessions = inject(SessionController);

  onInit(ctx: Context): void {
    // 注册服务、挂行为都走 cordis 原生 ctx
  }

  onDispose(): void {}
}
```

- 依赖写成**字段注入**：`inject(Token)` / `inject.optional(Token)` / `inject.all(Token)`；不写 `static inject` 数组、不按 `ctx.get("名字")` 取服务。
- 只注入**契约**（`@Injectable() abstract class` 或 `./compat` 给的令牌）；实现类只出现在清单里。
- 配置类型从 `static Config` 或**构造参数**推导（`static Config` 优先）；两样都没有时是 `unknown`，`configure` 也就不接受任何字段——要可配就写构造参数或 `static Config`。
- 多值令牌的实现类**再写一次 `@Injectable({ multi: true })`**：`multi` 不会随继承自动带上，漏写会让它变成单值令牌（第二个实现静默覆盖）。契约上写 `@Injectable({ multi: true })` 只管令牌形态。
- 生命周期承诺：`onInit` 抛错 → 应用不启动、已启动的行逆序卸载；`onDispose` 执行时依赖仍可读。
- `inject.optional(X)` 只在「装配里根本没有 X」时给 `undefined`；有提供者但未就绪与必填一样等。

## 适配行（`./compat`）

```ts
@Injectable()
class SessionStatsDefault extends fromCordis(SessionStatsPlugin) {
  private readonly projections = inject(SessionProjectionStore);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, { sessionProjections: this.projections });
  }
}
```

- `fromCordis(契约, 上游)` / `fromCordis(上游)` / `fromCordis(契约)` 三形态：契约面来自上游发布的服务；单参是上游时令牌从包名派生；单参是契约时是纯实现行。
- **令牌只有"继承契约"一条来源**：适配行 `extends fromCordis(契约, 上游)`，令牌就是契约（`InjectionToken` 造的也是类，同样能 `extends`）。
  - **禁止** `@Injectable({ token: … })` / `{ token }` 这种"手工指定令牌"的写法——`InjectableOptions` 里没有这个选项，写了就编译不过。
  - **令牌不能是上游类**：`fromCordis(UpstreamClass, UpstreamClass)` 会 `extends` 上游类、跑它的构造（`Service` 子类会拿 `undefined` 当 ctx）。上游类只是被包装的实现：要契约就写 `contract/` 里的抽象类，或单参 `fromCordis(UpstreamClass)`。
  - 需要"每行一个令牌"（动态类，如 `@McpClient(…)`）时用**组合**（借 `fromCordis` 产物的 `mount`），不要继承它再改写令牌。
- `mount(ctx, config?, deps?)` 的 **deps 只在读取时替换**，不注册进 cordis：上游在 `apply` 现场按名字读的东西从 deps 给；上游把 ctx 交给 cordis 内部（`ctx.plugin(带 static inject 的类)`）时它读的是 store，deps 不生效——那类依赖必须由清单里的行提供。
- **`onInit` 里必须 `mount`**：忘了 `mount` 的适配行在装配期就报错（契约面为空），不会把空壳漏给消费方。
- **本仓没有 `toCordis()` 工厂**：行装配一律走 `provideXxx()` / `mountRow`。清单里出现普通 cordis 插件对象时，`assertDslEntry` 只认「带 `kProvider` 标记」的 `PluginProviderEntry`（上游插件先用 `fromCordis()` 包成 Provider），裸插件直接报错——判据是 `assembly.spec.ts`「裸 cordis 插件不能直接进装配」。

## 槽贡献行（`@Slot`）：登记即回滚

```ts
@Slot({ register: [{ at: "root", component: Panel }] })
export class PanelContribution extends SlotContribution {
  private readonly tabs = inject(SidebarRightTabs);

  override onInit(): void {
    super.onInit(); // 基类：应用 `@Slot` 声明，并把它自己接住
    this.own(this.tabs.register(guide())); // 别人注册表里的登记：同样 own 住
  }
}
```

- **一句话**：**凡是往别人的注册表里写，都必须经 `own()`**。
- 为什么：一行会**卸载后重挂**（`bootstrapApplication` 每行一个 fiber；per-agent 装配、开发期换树都走同一条路）。行自己 provide 的服务随 fiber 消失，**注册进别人注册表的东西不会**——不 own 就活过自己的 fiber，下一行再注册一次就抛 `already registered`。
- `own()` 收的是**撤销函数**（一般就是注册表 `register` 的返回值）；`onDispose` 时**逆序**跑（后登记的先撤），且只跑一次（重复 `onDispose` 幂等）。同一个 disposer 传两次**不去重**——调用方自己负责。
- **子类 override `onDispose` 必须 `super.onDispose()`**：不然基类 own 住的那批静默不回滚，症状还是 `already registered`。
- `@Slot` 声明里的贡献（`root` / `scope` / `register` / `registerFactory`）由基类自己 own，不用手写。
- **`locale` 面同样可撤销**：`installLocale` 返回撤销函数（`own()` 记账），所以同一行重挂不会再撞 boot-once；「第二条 locale 行」仍然抛（同一时刻只装一套字典）。判据 `packages/zephyr/zephyr-app/src/client/renderer/__tests__/slot-own.spec.dom.ts`。

判据：`zephyr-app/src/client/renderer/__tests__/slot-own.spec.dom.ts`（挂载后有、卸载后干净、`own()` 逆序且幂等）。

## 令牌

- **服务令牌写真实类型**：契约类就是令牌；`InjectionToken` 只用于没有服务类型的纯值配置。
- **多值令牌在声明处定**：契约 `@Injectable({ multi: true })`，注入端 `inject.all(Token)`。
- **上游别名**：上游按驼峰名严格读我们的服务时（`sessionPersistence` / `settings`），在契约上写 `@Injectable({ name: "sessionPersistence" })`，装配时按别名再发布一份。

## 事件

- **事件是一个类，不是字符串**：`class SessionFlush extends EventEmitter<[SessionId]> { constructor() { super("session/flush"); } }`。名字拼错、参数不符、回调签名不符都在编译期报出来。
- **参数表写在泛型里**：`EventEmitter<[SessionId, boolean]>` 是**参数表**，不是单个 payload；无参事件不写泛型。返回值用第二个泛型。
- **事件挂在宿主上，字段名带 `$`**：`readonly flush$ = new SessionFlush()`；装配时框架对每个 `EventEmitter` 字段调 `onInit(ctx)`，不需要额外接线。
- **事件类不标 `@Injectable()`**（字段形态）；要当装配行时它和普通 Provider 一样进清单。
- **瀑布用 `onWaterfall`**：监听者比 `on` 多一个 `next`，用错方法编不过。
- **事件类放包的 `events.ts`，出口挂命名空间**：`export * as Events from "./events.ts"`（例：`packages/agent/dsh-session/src/contract/index.ts`）。

## 边界

- **本包不按运行环境分面：包根两端共用**。两端的装配入口都从包根取 DSL 与装配内核（cordis 在浏览器里是合法
  运行期）；没有"浏览器专用"说明符，判据是 `package.json` 的 `exports` + `just audit` 的面边界，取舍见[包出口设计](../designs/20261113-包出口.md)。
- **不拿"浏览器专用面"兜别人的宿主泄漏**：上层若把只属于宿主的包根引进浏览器图，症状是构建期
  `MISSING_EXPORT`（`node:*` 具名导出在替身里不存在），修法在上层换说明符或改值转出——本包不加分面去绕。
- **不引入全局共享状态**：运行上下文只由配置构造（`AppEnv` 这类值在装配入口显式给）；不在模块作用域存可变单例、不读进程级环境变量做隐式配置。
- **声明式边界**：业务包只写 `@Injectable()` + 字段注入 + `provide([...])` + `fromCordis`；命令式读取（`ctx.get` / 手工 `provide` / `ctx.inject`）只允许出现在框架与聚合层的适配代码里。
- **`reflect.provide(name, value)` 在装配期是一等形态——但只在装配期**：`bootstrapApplication` 会在每一行
  `onInit` 之后（`src/bootstrap.ts` 的 `adoptNamedServices`）与全部装配完之后各扫一次 cordis store，把
  `name → 令牌` 对上补进令牌表，所以「装配期按名字发布」的实例，`inject(Token)` 一样拿得到（上游在自己 `apply`
  里按名字发布的服务就靠这两次扫描接上）。**缺口只在「晚于装配期」**：两次扫描之后才 `provide` 的名字不会被
  采纳，那时的 `inject(Token)` 拿不到——要晚发布，就得给它一个令牌/DSL 形态，而不是靠名字。
  两种正当用法（都出现过，别再各判一遍）：**上游发 → 我们采纳**（适配行、`sidebarRightTabs` 这类无行的能力）；
  **我们发 → 上游按名字读**（`storage.backend.rdb` 这类上游协议 key，名字由上游的拼法函数给出，没有令牌可选）。
- **`inject` 定的是「怎么读」，「谁先」由「清单里有没有以它为令牌的行」决定**：`orderByDependencies`
  只按令牌找行（`src/bootstrap.ts` 的 `byToken`），所以同一个 `inject(Token)` 有两种顺序语义：
  - **有一行以它为令牌**——`{ provide: Token, … }` 条目、`@Injectable()` 的实现类行、`fromCordis(契约, 上游)`
    的适配行（令牌就是契约，面在 `bindFace` 里换上）——依赖边成立，拓扑排序把提供方排在消费者之前，
    **清单里怎么写都行**。
  - **值令牌没有行**——`InjectionToken`，或抽象面由某个上游行在 `onInit` 里 `reflect.provide(name, …)`
    发布、清单里没有以它为令牌的条目——**没有依赖边**，`inject(Token)` 只是把读法从 `ctx.get(name)` 换成
    类型面，**顺序仍靠清单行序**：消费者排在发布方之前，装配期报「没有提供者：<名字>」（`ctx.get(name)`
    时代是 `onInit` 里读不到——同一个前提，只是报错更早、更指得出是谁）。
    例：`sidebarRightTabs`（值令牌，注册表由 `packages/agent/dsh-conversation/src/ui/shell/sidebar-right-slots.ts`
    那行 `mount` 时发布，所以 `provideSessionShellSlots()` 里发布方排在消费行之前是**前提**）与 `fileDrag`
    （类令牌 `FileDragDefault`，清单里就是一行，排哪都行）。
    与上一条是同一件事的两面：上一条管「**晚于装配期**发布的不被采纳」，这一条管「**装配期内但晚于消费者**
    发布的值令牌要靠行序」。
  - **判据（两种，任选其一）**：① 读清单——这个令牌有没有一行以它为 `provide:` / 实现类 / 适配行的契约？
    有就是依赖图，没有就是行序。② 运行期——把一个消费者挪到发布方之前重跑装配：有边的会自己排回来
    （照常起来），没边的报「没有提供者：<名字>」。
- **装配错在启动前暴露**：令牌没有提供者时，装配阶段就失败并报出「谁需要谁」；编译期 `ProvidersCoverage` 再挡一次。

## 禁止按名字读服务（cordis 老写法）

**任何业务代码都不许按名字读服务**：`ctx.get("name")` / `ctx.reflect.get("name")` / `ctx.reflect.provide("name", v)` 全部禁止。
它们是 cordis 的老写法——名字是字符串、没有类型、拼错要到运行期才发现，而且读回来只能是 `any`/`unknown`，
调用方只能 `as unknown as` 收窄。

**唯一允许的位置**（清单是**封闭**的：新增一处要先按下面的「判据」判一遍，判成「改不动」才写进来）：

1. `zephyr/src/bootstrap.ts` 的 `adoptNamedServices` —— 「名字 → 令牌」的采纳本身，就是这条规则的反面。
2. `zephyr/src/compat/from-cordis.ts` 的适配桥 —— deps 的读面替换与上游 `provide` 的记录。
3. `zephyr/src/bootstrap.ts` 的 `mountRow` —— **单行装配**（per-agent / 工具侧现装一行）没有令牌表：
   依赖是从**装它的那个 ctx** 上按 provider 元数据里的名字读的（`ctx.get(meta.name, false)`）。
   读得到根上发布的服务，也读得到这个 agent 自己那层——这正是「scope 上按调用方读」那件事，
   而单行装配没有清单可以让它 `inject`。判成正当：名字来自 `tokenMetaOf(provider).name`（同一个 home），
   不是手写字符串。
4. `zephyr-app/src/connection/connection.service.ts`（`ctx.get("connection", false)` 与
   `ctx.inject(["connection"], (scoped) => scoped.get("connection", false))`）—— **晚绑定 + 要上游实例本身**：
   上游是函数插件（`apply` 里 `new HostConnectionService(...)` 再 `ctx.provide`），发布的时刻在
   `mount` 返回之后（实测立刻读是 `undefined`），而 `inject` 的填充期**早于**它；并且这里要的是那个
   **上游实例**（给它的 `generation` 装兜底 observable、拿它的共享 fetch 分派器），不是我们的契约面——
   `inject.optional(Connection)` 两件都做不到（拿到的是契约代理，且那时还没有）。
5. `configurable-sandbox/src/runtime-contexts.service.ts`（`current.ctx.get("approval", false)`）—— **别人的 scope**：
   `current.ctx` 是**上游 agent 的 ctx**（prompt 组装回调里拿到的那个），它的 `approval` 是上游在 agent 装配期发的；
   我们的令牌绑不到别人的 ctx（`EventEmitter` / 字段注入都只能绑本行）。与第 4 条同类（晚绑定），只是作用域是 agent 而非应用根。
   读回来只用一次（渲染审批上下文），改成 `inject` 需要上游在 prompt 组装面给出显式成员——那是上游改造，不现实。
6. `zephyr-dev/src/http/serve.service.ts`（`ctx.get("connection", false)`）—— 同上（晚绑定），
   而且读的是 **host 侧才有的** `authorizeIndex`（页面响应的准入），它不在「浏览器侧连接面」契约里。
7. `zephyr-ui/src/client/schema-form/hints.ts` / `index.ts`（`ctx.root.reflect.get(SERVICE_NAME, false)`）
   —— **运行期自注册服务的探测**：本包是内联库、不是装配行，提示面由它在 `apply` 里 `reflect.provide`
   出来，装配清单里没有以它为令牌的条目；两次读的用途是「另一份副本装过没有」的**存在性探测**，
   `inject` 的「填充期必须有提供者」这条语义在这里不成立。判据见 `hints-injection.spec.ts`。

8. `zephyr-dev/src/internal/server-hmr.ts`（`this.rowCtx?.get("mux-server", false)`）—— **两段 apply**：
   `devProviders()` 把这一行叠在应用清单**之前**，而 wire 载体（`provideMuxServer()`）在应用清单里；
   `inject` 的填充期只认同一个清单里的依赖边，跨 apply 求值只会拿到 `undefined` 且不再更新——症状是
   「传输层忙碌判据静默缺席」（mux 有在途调用时照样换树）。晚绑定读不进依赖图，所以这里按名字取。
   判据：`zephyr-dev/src/__tests__/server-hmr.spec.ts`「有在途调用时等着，空了才换树」。
9. `zephyr-app/src/client/connection/connection.service.ts`（`ctx.get("connection", false)` 之后才 `ctx.provide`）
   —— **发布前的占位检查**，不是「读服务来用」：`connection` 是上游按名字严格读的协议名，我们必须在根 ctx 上
   按这个名字发布；混合装配里宿主面先在时让位，否则重复注册直接抛。名字会不会被占取决于宿主装了什么，
   编译期不可知。与第 6 条同族（同一个上游协议名）。**没有用例**。
10. `zephyr-app/src/client/remote/remote.service.ts`（`this.rowCtx?.get("client-scope-resolver", false)`）—— **三元环**：
    `RemoteDefault` → `ClientScopeResolver` → `SessionControllerDefault` → `RemoteDefault`；写成 `inject`
    环上的 fiber 永远停在 pending（症状：客户端一个端点都不发）。晚绑定读不进依赖图。
    判据：`client/remote/__tests__/answer-wait.spec.ts`（用 `ScopesStub` 当解析面）。

其中四处有用例守着：`api-gateway.spec.ts`（第 4 条）、`hints-injection.spec.ts`（第 7 条）、
`server-hmr.spec.ts`（第 8 条）、`answer-wait.spec.ts`（第 10 条）；第 5、6、9 条没有用例。
`serve.service.ts` 的准入那一段**也没有**用例——它只有一个调用点，改它时要自己验（浏览器 cookie 没下发时
`/api/remote.mux` 的 upgrade 会被 401）。

### 该用什么

| 场景                           | 写法                                                                                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 本行需要某服务                 | `inject(Token)`（字段初始化，填充期解析）                                                                                                            |
| 可能没有                       | `inject.optional(Token)`                                                                                                                             |
| 装配完成后才探测               | `app.get(Token)`（`bootstrapApplication` 的返回值，不是 `ctx.get`）                                                                                  |
| 上游只按名字发布、我们没有令牌 | 先**补令牌**（在拥有该服务的域定义），让 `adoptNamedServices` 接上；补了令牌也只有**读法**变了，顺序仍靠行序（见「边界」里 `inject` 的两种顺序语义） |

### 判据

```sh
grep -rn '\.get("[a-zA-Z]\|reflect\.get(' packages --include='*.ts' --include='*.tsx' --exclude-dir=dist --exclude-dir=node_modules \
  | grep -v __tests__ | grep -v 'zephyr/zephyr/src/\(bootstrap\|compat\)'
```

**期望命中只落在上面例外清单里**（清单已按现状对齐到 1–10 条；多出来的命中就是新写的绕过，按判据重判）。
`--exclude-dir=dist` 是必需的：产物里有同形代码，不排除就永远假红。
新出现的行一律按「改不动的才进清单」判，别直接加进来。

### `reflect.provide` 的例外（只有一种）

**上一节那条「装配期的 `reflect.provide` 是一等形态」要按这一条收窄**：它只适用于「**我们发 → 上游按名字读**」
的对接——即名字是**上游协议的拼法函数给出来的**（`storageBackendServiceKey(RDB_STORAGE_BACKEND)` 这种），
我们没有别的选择。

其余情况下「发布服务」都走令牌：清单里的 `{ provide: Token, useValue }`、`@Injectable()` 的 Provider 类、
或多值 `provide([...])`。

判据：`grep -rn 'reflect\.provide(' packages --exclude-dir=dist --exclude-dir=node_modules | grep -v '_test\|__tests__' | grep -v 'zephyr/zephyr/src/\\(bootstrap\\|compat\\)'`
——期望**只剩两类**：「上游协议 key」的发布（`storageBackendServiceKey(...)` 这种），与上文例外清单第 7 条的
运行期自注册提示面（`zephyr-ui/src/client/schema-form/index.ts`）。每处都要带理由，别按数字记。

### 依赖必须显式声明，杜绝动态

**没有「按任意 ctx 查服务」这条退路**——包括 `ctx.get(name)`、`ctx.reflect.get(name)`，以及任何把它们包一层的
`serviceOf(ctx, Token)` 之类。一条都不做。

依赖关系只有一种表达：**显式声明**

- 本行依赖：`inject(Token)` / `inject.optional(Token)`（字段初始化，填充期解析，缺提供者在装配阶段就报）；
- 清单条目：`{ provide: Token, useValue }`；
- scope 上的依赖：**和 agent scope 一样做额外声明**（`@AgentScoped()` 那种形态），不靠运行时按名字取。

**遇到「必须按调用方 ctx 读」的诉求时，先问三个问题**（三个都比 `serviceOf` 好）：

1. 这个依赖能不能**显式声明**？（多数情况可以，只是当初为了少写一行才走的动态）
2. 这个**双向依赖**能不能拆成单向？（注册表模式：后初始化的一方把钩子**注册到**先初始化的一方，而不是反过来读）
3. 上游那个「按调用方 ctx」的语义，能不能**换成我们声明的 scope 令牌**？

判据：

```sh
grep -rnE 'serviceOf|\.get\("[a-zA-Z]|reflect\.get\(' packages --include='*.ts' --include='*.tsx' \
  --exclude-dir=dist --exclude-dir=node_modules \
  | grep -v __tests__ | grep -vE 'zephyr/zephyr/src/(bootstrap|compat)'
```

——**期望命中只落在上面例外清单里的调用点**（`scoped.get(` 属上游 session scope 的 API，不计；但要在调用点注明）。
框架面**没有** `serviceOf` 这个 API：全仓只剩 `agent-ex/session-rdb` 里一个文件内的私有 helper，别照旧写法再引一个。

**`-E` 是必需的**：这条判据用 BRE 写时 `|` 是**字面量**而不是「或」——那样它找的是「`serviceOf|…` 这个整体字面量」，
**恒 0 命中（假绿）**。判据里的正则一律用 `-E`；review 时要专门看一眼「判据自己写错导致永远绿」。
