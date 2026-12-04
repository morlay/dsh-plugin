// 依赖清单的判据：哪些「看起来没 import」其实必须保留。
//
// 这个文件是工具**唯一一条规矩的 home**——扫描与报告只按这里的规则走，别在别处再写一份白名单。
//
// 语义约定：`keepReason()` 返回**必须保留**的理由；返回 `undefined` 才表示「能删」。

/** 一个包的源码扫描结果。 */
export interface Scan {
  /** 源码里出现过的裸说明符对应的包名。 */
  readonly used: ReadonlySet<string>;
  /** 源码里出现过的裸说明符原文（排错用：`@morlay/x/server` 与 `@morlay/x` 都留）。 */
  readonly specifiers: ReadonlySet<string>;
}

/** 从裸说明符取包名：`@scope/name/sub` → `@scope/name`，`name/sub` → `name`。 */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? specifier);
}

/** 是不是裸说明符（相对路径、绝对路径、`node:` 内建、`#` 导入映射都不算）。 */
export function isBareSpecifier(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.startsWith(".") || value.startsWith("/") || value.startsWith("#")) return false;
  if (value.startsWith("node:")) return false;
  if (value.includes("://")) return false;
  return true;
}

/**
 * 这份依赖**必须保留**的理由；能删就返回 `undefined`。
 *
 * 五条判据各自对应一类「AST 里看不到但确实需要」的依赖。想放宽其中某条，
 * 先改这里再改 `src/__tests__/rules.spec.ts`——测试按这些理由逐条断言。
 */
export function keepReason(input: {
  /** 依赖名（`package.json` 里的键）。 */
  readonly name: string;
  /** 本包自己的包名。 */
  readonly self: string;
  /** 源码里用到的包名。 */
  readonly used: ReadonlySet<string>;
  /** `scripts` 里的全部命令文本（拼在一起）。 */
  readonly scripts: string;
  /**
   * 清单里**除三份依赖清单之外**的全部文本（`exports` / `files` / `dsh` / `remotes` / …）。
   *
   * 这些字段会用**字符串**点名包：`AppEnv.remotes` 列 `dsh-llm`、`dsh.desktop` 列图标、出口生成器
   * 按 `files` 读——AST 里一个 import 都没有，但删了对应依赖装配就散。
   */
  readonly manifest: string;
  /** 同一份清单里的其它依赖名（判 `@types/x` 用）。 */
  readonly siblings: ReadonlySet<string>;
}): string | undefined {
  const { name, self, used, scripts, manifest, siblings } = input;

  // ① 源码里 import 了：这就是本工具要保的那一类。
  if (used.has(name)) return "源码里 import 了";

  // ② 自引用：包把自己的名字写进 devDependencies，是为让**包内测试走包名**（守 exports）。
  //    只有真的按包名 import 了自己才算（上面的 ① 已经覆盖）；**光声明不 import 就是死依赖**。
  if (name === self) {
    return used.has(self) ? "自引用（包内测试走包名，守 exports）" : undefined;
  }

  // ③ `@types/x`：实际消费方是 tsconfig 的 `types` 与编译器的解析链，AST 里看不到。
  //    目标包还在（源码用着，或还挂在依赖清单里）时这份类型才有意义；目标包已经没了，这份类型
  //    就是上一轮删剩的（删 `js-yaml` 之后 `@types/js-yaml` 该跟着走）。
  //    `@types/node` 不是「某个包的类型」而是 Node 内置类型面（tsconfig 的 `types: ["node"]`），永远保。
  if (name.startsWith("@types/")) {
    const target = name.slice("@types/".length);
    if (target === "node")
      return "@types：node 是 Node 内置类型面（tsconfig 的 types 读，AST 不可见）";
    if (used.has(target) || siblings.has(target)) return `@types：${target} 在用`;
    return undefined;
  }

  // ④ scripts 里点名：构建链与检查工具（`tsdown` / `oxlint` / `vitest`）在命令里按名字出现，
  //    AST 里没有 import。
  const bare = name.replace(/^@[^/]+\//u, "");
  if (scripts.includes(name) || scripts.includes(bare)) return "scripts 里点名";

  // ⑤ 清单的其它字段里点名：`remotes` 清单、`dsh.desktop`、`exports` / `files` 这类字段按**字符串**
  //    引用包（`AppEnv.remotes` 列 `dsh-llm` → 运行时动态 import），删了装配就散。
  //
  //    按裸名（去掉 `@scope/`）也要匹配：清单里写的是 `dsh-llm`、依赖键是 `@deepseek-ai/dsh-llm`，
  //    两边对不上但指的是同一个包。裸名要够长（≥ 6）才匹配，否则 `vite` / `react` 这种短名会在
  //    任意文本里误命中（例如某个 `files` 路径里含 `react` 片段）。
  if (manifest.includes(name)) return "清单其它字段里点名";
  if (bare.length >= 6 && manifest.includes(bare)) return "清单其它字段里点名";

  // ⑥ 生成物里才出现的运行时：rolldown 给装饰器注入的 helper 来自 `@oxc-project/runtime`
  //    （`helpers/decorate`），AST 里一个 import 都没有——它的消费方是**产物**，不是源码。
  //    声明它的地方只有一个：`packages/boot/dsh-oxc-node`（本仓库的 TS 运行时入口，
  //    `oxc-transform` 与它必须同版本线）。框架包不声明它：那是 node 侧的补强，不进运行时契约。
  if (name === "@oxc-project/runtime") return "生成物运行时（rolldown 注入的 helper，AST 不可见）";

  return undefined;
}

// ── 类型纪律的判据（判据 6 契约面值边）
//
// 见 `packages/zephyr/zephyr/.agents/designs/20261113-类型约束.md`。**面判定只在这里定义**：
// 扫描与报告都按这里的规则走，别在别处再写一份。
//
// 判据 7（双断言 `as unknown as`）**不在这里**：由 lint 规则 `typescript/no-unsafe-type-assertion` 守，
// `just lint` 是唯一入口，`just audit` 不再重复计数（记录见 `.agents/standards/how-to-verify.md`）。

/**
 * 契约 / 端点面：`src/{contract,endpoint}/**`——两端共用，值边会把宿主行拖进浏览器。
 *
 * 「值边」的口径在 `package-audit.ts` 的 `Occurrence.value`：静态 `import` / 再导出 / 副作用导入里的值位置；
 * `import type` / `export type` 不建绑定、不进产物，不算值边（它们受**唯一化**那条判据管，见下）。
 *
 * **子路径与包根同等对待**：`@deepseek-ai/dsh-llm/remote` 与 `@deepseek-ai/dsh-llm` 都会把上游那个包
 * 拉进浏览器闭包（前者只是少引几个符号），判据只认「是不是上游」。
 *
 * 这一行曾经只判包根，于是 `dsh-agent` 的 `endpoint/index.ts` 用
 * `export { TYPERT_REMOTE as LLM_REMOTE } from "@deepseek-ai/dsh-llm/remote"` 从判据底下溜了过去：
 * 注释说的是「值边会把宿主行拖进浏览器」，实现只覆盖了一半。**注释与实现必须一起改**。
 */
export function isContractOrEndpointFace(file: string): boolean {
  return /(^|[\\/])src[\\/](contract|endpoint)[\\/]/u.test(file);
}

/**
 * 是不是测试代码（`__tests__/**`）。
 *
 * 用途：deps 键的 remote 字面量扫描（测试里写说明符是正当的）与子入口面纪律的豁免
 * （`isSubentryDisciplineExempt`）。
 */
export function isTestPath(file: string): boolean {
  return /(^|[\\/])__tests__[\\/]/u.test(file);
}

/**
 * 上游包的说明符：`@deepseek-ai/<name>` 与任意子路径 `@deepseek-ai/<name>/<subpath>`。
 *
 * 判据 6 只看「是不是上游」，**不看写法**：子路径（`/remote`、`/types`、`/src/brand.ts` …）与包根
 * 一样会把那个上游包拉进闭包，只判包根就是漏判（见 {@link isContractOrEndpointFace} 的注释）。
 */
export function isUpstreamSpecifier(specifier: string): boolean {
  return specifier.startsWith("@deepseek-ai/") && specifier.length > "@deepseek-ai/".length;
}

// ── 上游包的两条判据：**唯一化**（谁承载）与**非承载者不许直连上游**（谁能直接用）。
//
// **① 唯一化**（`summarize.ts` 的 `conflicts`）：一个上游包的一个**面**，在本仓只许**一个**包导入它。
//    任何导入都算**（`import type` / `export type` 也算）：类型边同样建立「谁负责这个面」的耦合，
//    而且 `@deepseek-ai/dsh-llm` 曾被八个包 import、其中七个只借类型 —— 那是后端代码溜进前端的通道。
//
//      import { ClientSessions } from "@deepseek-ai/dsh-api-session-controller/src/client/…";  // 算
//      import type { ISessions } from "@deepseek-ai/dsh-api-session-controller/client";        // 也算
//
// **② 非承载者不许直连上游**（`summarize.ts` 的 `carrierOfFace` + `bypasses`）：某个上游**面**一旦有了
//    本仓承载者（那个面的唯一导入方），**其他包一律不许再直接 import 那个面——`import type` 也算**。
//    消费方只能从承载者的出口取：类型走 `@morlay/<承载包>/contract`（或 `/endpoint`），值走
//    `@morlay/<承载包>`（包根 = 宿主值面）。
//
//    与「唯一化」不是同一件事，两条都要：
//    - 唯一化按 `pkg#面` 计数 —— **两个人抢同一个面**才红；
//    - 这条判「面已有主、第三个包还直接 import」—— 哪怕桶里一直只有它一个人（「我只是路过来看一眼」）。
//    盲区在**写法**：同一个面写成 `P/src/client/x.ts` 就换了个桶，所以源码子路径先按
//    `upstreamFaceOfSource` 归到面上再判（`dsh-conversation` 绕过 `dsh-session` 就是这么发生的）。
//
//    为什么类型边也禁：`import type` 不产生运行期依赖，但它建立的是对上游包的**认知耦合**——
//    「谁负责这个上游面」变模糊，上游形状一变所有只借类型的包跟着动，那正是后端代码顺着类型边溜进前端的
//    通道（`@deepseek-ai/dsh-llm` 曾被八个包 import，其中七个只借类型）。
//
//    例外只有三类：**承载者自己**（`dsh-agent` 引 `@deepseek-ai/dsh-llm` 是它的本职）、**声明面**
//    `pkg/remote`（`TYPERT_REMOTE` 是交出去装的多值令牌，多处挂载是设计，见 `UPSTREAM_SHARED_FACES`）、
//    以及**框架层**（`isFrameworkGroup`：直连上游源码是它的复用方式，见下 ③）。
//    纯 util 上游包没有面，也就没有承载者，不在两条判据的计数里（见 `UPSTREAM_UTIL_PACKAGES`）。
//
// **③ 按层**：上面两条是「上层怎么复用上游」的判据；框架层（`zephyr`）走的是另一条口径——直连
//    `@deepseek-ai/*/src/*` 源码子路径，且不引上层包。两套并行的理由与判据见下「上游复用的两条口径」。

/**
 * 唯一化判据的豁免：**没有面的纯 util 上游包**（多个消费者是设计，不是「两个 owner」）。
 *
 * 判据按 `pkg#face` 计数，根导入被记成 `#host`——对插件包这是对的（默认入口就是宿主侧那一份），
 * 对纯函数库则是**一个虚构的面**：它没有绑定、没有状态，装几次都是同一份纯函数，调用方再多也不存在
 * 「谁拥有它」的问题。`dshHomePath()` 就是这样：三个 profile 包各 `import { dshHomePath }` 算的是
 * 自己的部署根，不是三次注册同一个面。
 *
 * 为什么用豁免而不是把它做进判据：机械上看不出「库」与「面」的差别（要看上游那个包有没有状态/绑定）。
 * 编不出来的规则就登记理由，别让下一个人以为漏了。
 */
export const UPSTREAM_UTIL_PACKAGES: ReadonlyMap<string, string> = new Map([
  [
    "@deepseek-ai/dsh-home-paths",
    "纯路径工具：`dshHomePath()` 无状态、无绑定；多个 profile 包各自 import 是设计，不是两个 owner",
  ],
]);

/**
 * 这个上游包是否免于唯一化计数（纯 util，没有面）。
 * @param name 上游包名（`@deepseek-ai/<name>`，不带子路径）。
 */
export function isUtilUpstreamPackage(name: string): boolean {
  return UPSTREAM_UTIL_PACKAGES.has(name);
}

/**
 * 免于唯一化计数的**面**：`remote`。
 *
 * `pkg/remote` 是**声明面**——那个模块里是这一组远程端点的 wire 描述符（`TYPERT_REMOTE`），它的用法是
 * 被交出去装起来：宿主半 `remoteDescriptor(() => import(…))` 登记、客户端半 `$mount(令牌)` 挂载。
 * 装载机制本身就是**多值**的（`RemoteDescriptor` 是 `@Injectable({ multi: true })`，`mountRemotes` 逐条装），
 * 所以「同一 `pkg#remote` 有几个本地引用方」不是 owner 冲突：引用的是上游同一份产物，没有第二份 truth。
 *
 * 真正的重复由**别的判据**守，不靠这条：`zephyr-app` 的 `mounted-namespaces`（读者 ↔ 挂载闭合）
 * 与端点认领差集（每个浏览器会调的组在宿主侧有认领者）。
 */
export const UPSTREAM_SHARED_FACES: ReadonlyMap<string, string> = new Map([
  [
    "remote",
    "remote 是声明面：`RemoteDescriptor` 本来就是多值令牌，宿主半登记 + 客户端半挂载同一份是设计",
  ],
]);

/**
 * 这个上游面是否免于唯一化计数（声明面，不是绑定面）。
 * @param face 面名（`host` / `client` / `remote` / `types` …）。
 */
export function isSharedUpstreamFace(face: string): boolean {
  return UPSTREAM_SHARED_FACES.has(face);
}

// ── 上游复用的两条口径：**按层**（框架层直连源码 / 能力层与扩展层走本地 owner 出口）。
//
// 用户口径原话：「框架侧复用走源码上游 `src/*`，不直接引用上游公开实现」。
//
// | 层 | 复用上游的方式 |
// | --- | --- |
// | 框架层（`zephyr`） | 直连 `@deepseek-ai/*/src/*`（源码子路径）：只取需要的符号，不引上游公开实现（包根出口，会拖它的运行期依赖），也不引上层包（架构倒置） |
// | 能力层 / 扩展层（`agent*` / `agent-ex*`） | 从上游面的**本地 owner** 出口取：`@morlay/<owner>`（值）/ `/contract`（类型）/ `/endpoint`（两端共用词汇） |
//
// **两套并行不是例外，是同一设计意图的两面**：框架层的定位就是「直连上游、组装能力」，所以它
// ① 在唯一化里**不进红名单**（同一个上游面被本层多个包共用是设计，见 `packages/zephyr/AGENTS.md` 判据④），
//    但仍算占面的人（上层再直连同一个面就红）；
// ② 直连 `/src/*` 无条件允许（不看上游有没有出口面）——它就是这条口径的受益者；
// ③ 反过来**不许**引上层包（`@morlay/dsh-*` / `@morlay/agent-*` 这类）：那是架构倒置，比值边严重。
// 上层包反过来做：不直连上游源码面（`/src/*` 只在上游没给出口面时才允许），一律从本地 owner 的出口取。
//
// 判据的实现：`summarize.ts` 的 `conflicts`（按 `report.group` 判层）、`carrierOfFace` + `bypasses`（非承载者直连）与 `inversions`（层方向）。

/**
 * 框架层的组名（`packages/<组>/<包>`）：**目录就是层的 truth**，不按包名前缀硬编码。
 *
 * 只有 `zephyr`：`packages/zephyr/{zephyr,zephyr-app,zephyr-ui,zephyr-dev,zephyr-cli,zephyr-rdb}`。
 * `zephyr-desktop` 是桌面壳（框架层的上层消费方，见 `packages/zephyr/AGENTS.md` 第 4 行）。
 */
export const FRAMEWORK_GROUPS: readonly string[] = ["zephyr"];

/**
 * 这个组是不是框架层。
 * @param group 组名（`packages/<组>` 的末段）。
 */
export function isFrameworkGroup(group: string): boolean {
  return FRAMEWORK_GROUPS.includes(group);
}

/**
 * 上层：能力层 / 扩展层 / bundle 层（框架层**不许**引这三个组的包）。
 *
 * 口径与 `deploy-values.ts` 的「上层三层」一致（那里也是这三组）；`boot`（`dsh-oxc-node` 这个 TS
 * 运行时入口）不在其中——它是框架的命令行/桌面壳自己的加载器，不属于任何域。
 */
export const UPPER_LAYER_GROUPS: readonly string[] = ["agent", "agent-ex", "dsh-bundle"];

/**
 * 这个组是不是上层（能力层 / 扩展层 / bundle 层）。
 * @param group 组名（`packages/<组>` 的末段）。
 */
export function isUpperLayerGroup(group: string): boolean {
  return UPPER_LAYER_GROUPS.includes(group);
}

/**
 * 是不是上游的**源码子路径**说明符（`@deepseek-ai/<包>/src/<文件>`）。
 *
 * 这条是「框架层直连上游」的唯一形态：`/src/*` 不经过上游的出口面（包根 / `/types` / `/client`），
 * 只取那个文件里的符号，不拖它的运行期依赖。
 * @param specifier 说明符原文（也可以是唯一化的桶名——`/src/*` 的桶名就是完整说明符）。
 */
export function isUpstreamSourceSpecifier(specifier: string): boolean {
  return isUpstreamSpecifier(specifier) && specifier.split("/")[2] === "src";
}

/**
 * `/src/*` 源码子路径的复用**是否允许**（按层）。
 *
 * - 框架组：无条件允许（它是这条口径的受益者）；
 * - 其他组：只在上游没给出口面时允许——直连源码是唯一写法。
 * @param input 导入方所在组、上游给没给出口面（`summarize.ts` 的 `isSourceOnlyUpstream`）。
 */
export function isSourceReuseAllowed(input: {
  readonly group: string;
  readonly upstreamHasExportFace: boolean;
}): boolean {
  return isFrameworkGroup(input.group) || !input.upstreamHasExportFace;
}

/**
 * 上游 `src/` 下**按面开目录**的那几个目录名（`src/client/**` 属 client 面…）。
 *
 * 用途：把源码子路径归到它的**面**上——`@deepseek-ai/P/src/client/sessions/service.ts` 拿到的是
 * `P#client` 那个面，与 `@deepseek-ai/P/client` 是同一件事的两种写法。判「非承载者直连」时两种写法要
 * 算到同一个面上，否则源码子路径就是唯一化的盲区（`dsh-conversation` 就这么绕过 `dsh-session`）。
 */
export const UPSTREAM_SOURCE_FACES: readonly string[] = ["client", "server", "types", "remote", "contract", "endpoint"];

/**
 * 源码子路径归到哪个面：`src/<面>/**` → 那个面；其余（`src/index.ts` / `src/brand.ts` / `src/commands.ts`）
 * → 包根面 `host`。
 * @param file 说明符里 `src/` 之后的相对路径（`client/sessions/service.ts`、`brand.ts`）。
 */
export function upstreamFaceOfSource(file: string): string {
  const head = file.split("/")[0] ?? "";
  const face = head.replace(/\.\w+$/u, "");
  return UPSTREAM_SOURCE_FACES.includes(face) ? face : "host";
}

/**
 * 架构倒置：框架层的包引了上层的包。
 *
 * 比「上游值边」严重：值边是「多装一份运行时」，倒置是**依赖方向反了**——框架层认识域之后，
 * 它就成了那一个域的框架，其他域装不进来（`packages/zephyr/AGENTS.md` 红线①）。
 * @param input 导入方所在组、被引包所在组。
 */
export function isArchitectureInversion(input: {
  readonly fromGroup: string;
  readonly toGroup: string;
}): boolean {
  return isFrameworkGroup(input.fromGroup) && isUpperLayerGroup(input.toGroup);
}

// ── 契约 / 端点面的上游值边：**零容忍，没有豁免表**。
//
// 这两面两端共用：一出现上游值边，引它的每个消费方（含浏览器半）都多一份上游运行时。所以判据就是
// 「不许有」，判据在 `package-audit.ts` 的 A / B 两段，一次跑完全部命中，不早退、不设数字基线。
//
// **该由谁来提供那个值**（三条腿，都不是豁免）：
//   ① 品牌铸造（`SessionId` / `SessionSeq` / `SessionLogOffset` / `ToolCallId` / `MessageId`…）——
//      消费方直连上游 `brand.ts` 子路径（那个文件只 `import type`，纯前端安全）；
//   ② 纯函数 / 错误类 / 常量 / 服务基类——搬包根（宿主值面）：宿主侧从 `@morlay/<pkg>` 取；
//      契约 / 端点面只 `import type`（服务基类还要配 `AssertCoveredStrict` 守卫）；
//   ③ 契约面自己要用的令牌 / 字符串 key——契约面**自声明**，再用
//      `AssertTrue<Equal<typeof X, typeof import("…")["X"]>>` 把它钉到上游同名常量上。
//
// 反例（曾经的漏洞，也是「为什么不能有表」）：`@deepseek-ai/dsh-llm/remote` 曾被 `dsh-agent` 的端点
// barrel 转出，引那个 barrel 的浏览器半被动拖进 llm 的 zod 表。

// ── 端点面的静态闭包（判据 A）：从 `src/endpoint/**` 出发，跟着 `./` 与 `../contract/**` 走一遍
//
// 判据：这条闭包里**不许出现上游值边**（`@deepseek-ai/*`，含子路径与 `export … from`）。
//
// **只算值边**：`import type` / `export type` 不建绑定、不进产物（`llm.endpoint.ts` 里
// `import type { LlmRuntime } from "@deepseek-ai/dsh-llm"` 是正当的——它只要形状），口径与判据 B 一致。
//
// **没有例外**：品牌铸造与纯函数在别处给（见上面「该由谁来提供那个值」的三条腿）。
//
// 为什么闭包而不是只看文件本身：端点 barrel 转出的一样东西，会被**引这个 barrel 的每个模块**继承。
// `dsh-agent` 的 `endpoint/index.ts` 曾写 `export { TYPERT_REMOTE as LLM_REMOTE } from
// "@deepseek-ai/dsh-llm/remote"`：那个文件本身只多了一行，但每个引 `@morlay/dsh-agent/endpoint` 的
// 客户端（含只做 subagents 转发的那个）静态闭包里都多了 llm 的一整套运行时。
//
// `src/ui/**` 同样可以有上游值边（`llm.endpoint.client.ts` 挂上游 `TYPERT_REMOTE` 是设计，且**唯一**
// 该挂的地方）；所以「ui 闭包里不许有上游」不是判据——那是实现细节，会随挂载方式漂。

// ── 面入口纪律（判据 A2）：`ui` 与 `endpoint` 两个面能引到的东西，会被**每个消费方**继承
//
// `@morlay/<包>/endpoint` 被客户端引一次，那条链上的每个文件都成了浏览器闭包的一部分；`src/ui/**`
// 同理（它是 `./ui` 出口）。所以这两个面里有一条无条件的硬规则：
//
//   **不许够到包根**——`from "../index.ts"`（`src/index.ts*`）与 `from "@morlay/<本包>"` 都是。
//
// 包根是**宿主桶**（root → server / web）：够到它等于把宿主侧整桶拉进浏览器半。要共享什么都有一份
// 该走的东西——面内 `./` 与**包出口** `@morlay/<本包>/contract`（自引到子出口是合规的，那正是「走出口」
// 的样子；`/server`、`/ui` 这些**别的**子出口不行——那是把宿主桶或浏览器桶整个拉进来）。
//
// **面外的一切都要判**（`../contract/**`、`../endpoint/**`、`../server/**`、包根）：相对路径够兄弟目录等于
// 把「面」退化成目录结构，改文件布局就破对外契约；`../contract/**` 尤其要判——它让同包不同出口的产物里
// 各内联一份契约类/令牌（多份实例，令牌身份对不上）。走出口才能把共享的那一份收在发布面里。
//
// 判据为什么该这么严：`ui` 面直连 `../endpoint/**` 等于把端点面的实现（含它转出的上游令牌）直接并进
// 浏览器半，而不是走出口；出口是发布面的一部分，改文件布局不会破对外契约。

/**
 * 受面入口纪律约束的面（`src/<面>/`）：`ui` / `client`（浏览器半）、`endpoint` / `contract`（两端共用面）。
 *
 * 四个面都是**入口面**：它们引到的东西会被每个消费方继承（`@morlay/<包>/endpoint` 被客户端引一次，
 * 那条链上每个文件都进浏览器闭包）。所以这四个面里不许用相对路径够兄弟目录，一律走包出口
 * `@morlay/<本包>/contract`。
 */
export const CONTRACT_ONLY_FACES = ["ui", "client", "endpoint", "contract"] as const;

/**
 * 这个文件落在哪个受约束的面里。
 * @param file 文件路径（Windows 分隔符也认）。
 * @returns 面名；不在 `src/{ui,client,endpoint,contract}/` 里则 `undefined`。
 */
export function contractOnlyFaceOf(file: string): (typeof CONTRACT_ONLY_FACES)[number] | undefined {
  const normalized = file.split("\\").join("/");
  return CONTRACT_ONLY_FACES.find(
    (face) =>
      normalized.includes("/src/" + face + "/") || normalized.startsWith("src/" + face + "/"),
  );
}

// ── 面矩阵（判据 `面边界` 的唯一 truth）：哪一面可以相对引哪一面。
//
// 出处（规则不自己编）：
// - `packages/zephyr/zephyr/.agents/standards/how-to-write.md:11-17`（目录布局：`contract` / `server` /
//   `endpoint` / 包根各放什么）；
// - `.agents/standards/ui-module.md:12`（「`ui→host` 与 `server→ui` 为零」）、`:31`（`ui` 不引包根：
//   包根聚合了宿主实现）、`:52-57`（`endpoint` 是**两端共用的契约**，无实现）——所以 `ui` 引 `endpoint` 合法；
// - 用户裁决：`server` 可以够包根（`*.provide.ts` 装配 root 的服务实现）；`ui` 可以用 `contract` 与 `endpoint`。
//
// 读法：行是**从**，列是**到**；表里没有的组合就是违规。
//
// | 从 ＼ 到   | 面内 `./` | `../contract` | `../endpoint` | `../server` | 包根 |
// | --------- | -------- | ------------- | ------------- | ----------- | ---- |
// | `ui`      | ✓       | ✓            | ✓            | ✗          | ✗   |
// | `client`  | ✓       | ✓            | ✓            | ✗          | ✗   |
// | `compat`  | ✓       | ✓            | ✓            | ✗          | ✗   |
// | `endpoint`| ✓       | ✓            | ✓            | ✗          | ✗   |
// | `contract`| ✓       | ✓            | ✗            | ✗          | ✗   |
// | `server`  | ✓       | ✓            | ✓            | ✓          | ✓   |
// | 包根      | ✓       | ✓            | ✓            | ✓          | —   |
//
// 豁免（理由见下）：`__tests__/**` 与 `src/testing/**`（「装整应用」是它们的职能）；`exports` 指向的
// 出口文件（它**就是**收拢共享契约的地方，判它等于判「不该开出口」）。
export const FACE_EDGES: ReadonlyMap<string, readonly string[]> = new Map([
  ["ui", ["ui", "contract", "endpoint"]],
  ["client", ["client", "contract", "endpoint"]],
  ["compat", ["compat", "contract", "endpoint"]],
  ["endpoint", ["endpoint", "contract"]],
  ["contract", ["contract"]],
  ["server", ["server", "contract", "endpoint", "root"]],
  // 包根是**门面**：它按 `exports` 把各面转出去，所以它可以引任何面（它不在「面」的约束里）。
  ["root", ["root", "ui", "client", "compat", "endpoint", "contract", "server", "testing"]],
]);

/**
 * 这一条「从某面到某面」的相对引用违不违规（查 {@link FACE_EDGES}）。
 * @param from 源面名（`ui` / `client` / `compat` / `endpoint` / `contract` / `server` / `root`）。
 * @param to 目标面名（同上；`root` 表示包根）。
 * @returns 是否违规。
 */
export function isForbiddenFaceEdge(from: string, to: string): boolean {
  const allowed = FACE_EDGES.get(from);
  if (allowed === undefined) return false;
  return !allowed.includes(to);
}

// ── 子入口面（`src/compat/**`、`src/testing/**` …）的相对导入纪律
// 子入口面是包的**子出口**：对外是一层门面，对内不该伸手进兄弟目录。所以这些面里只许 `./` 与
// 包名/出口，跨目录的 `../` 一律禁——否则"面"退化成目录结构的一部分，改文件布局就破面向外契约。

/**
 * 被约束的子入口面目录名（`src/<面>/**`）。
 *
 * 五个面各是一个**子出口**：`ui` / `client`（浏览器半）、`server`（宿主半）、`compat` / `testing`
 * （兼容层与测试面）。它们之间共享的契约与令牌必须走**包出口**（`@morlay/<包>/contract`），不能靠
 * `../contract/…` 够过去——否则同一个出口的产物里会各内联一份契约类/令牌（多份实例，令牌身份也对不上）。
 */
export const SUBENTRY_FACES = ["ui", "client", "server", "compat", "testing"] as const;

/**
 * 这个文件落在哪个子入口面里。
 * @param file 文件路径（Windows 分隔符也认）。
 * @returns 面名；不在任何子入口面里则 `undefined`。
 */
export function subentryFaceOf(file: string): string | undefined {
  const normalized = file.split("\\").join("/");
  return SUBENTRY_FACES.find(
    (face) =>
      normalized.includes("/src/" + face + "/") || normalized.startsWith("src/" + face + "/"),
  );
}

/**
 * 这个文件是否落在某个子入口面里。
 * @param file 文件路径（可含任意前缀，Windows 分隔符也认）。
 */
export function isSubentryFaceFile(file: string): boolean {
  return subentryFaceOf(file) !== undefined;
}

/**
 * 说明符是不是往父目录走（`../` / `../../` / `..`）。
 *
 * 只是**候选**：面内的 `../`（解析后仍在同一个 `src/<面>/` 下）是合法的——判据按解析结果定，
 * 由调用方用面根比对。
 * @param specifier 说明符原文。
 */
export function isParentSpecifier(specifier: string): boolean {
  return specifier === ".." || specifier.startsWith("../");
}

/**
 * 子入口面纪律（`summarize.ts` 的那条）的豁免：测试目录与**发布出去的测试装配面**。
 *
 * 两类同一个理由——**它们的职能就是装整应用**：
 *
 * - `__tests__/**`：用例装整个应用是正当的（测的就是装配后的形态）；
 * - `src/testing/**`：这是同一件事的**发布形态**——包的 `exports` 把 `./testing` 发出去，
 *   `full-app.ts` 起整份 provider 清单、`fixtures.ts` 装 app-env、`local-transport.ts` 换传输，
 *   消费方（别的包的用例、下游装配）用它就是要把整应用装起来。跨面引用是这个面的职能，不是失手。
 *
 * **反方向的代价更大**：`full-app.ts` 要的是 `provideWeb` 这种**实现**（`configureWebStartup`），
 * 实现只在包根那一桶里，走包出口就只能引 `@morlay/<包>` 本身——那才真把宿主桶（root → server / web）
 * 变成 `./testing` 出口的运行期边，而 `./testing` 是这个包**发出去的**面，一引包根就把它的产物绑在宿主侧。
 *
 * 口径与 `isTestPath` **分开**：`src/testing/**` 仍然是生产面（面边界、扩展边界照判——那里装整应用
 * 不等于可以让面互相伸手）。只有这条「面不许跨面」的纪律豁免它，理由只对这一条成立。
 * @param file 文件路径（Windows 分隔符也认）。
 */
export function isSubentryDisciplineExempt(file: string): boolean {
  if (isTestPath(file)) return true;
  return /(^|[\\/])src[\\/]testing[\\/]/u.test(file);
}

// ── 端点认领差集（`remote-claims.ts` 的规则面）
//
// 判据：客户端会调的每个 remote 组，宿主侧必须有认领者，且该认领者所在的行必须出现在应用的装配清单里。
// 组名级——只抓「整个组没认领」（浏览器侧 404 的形态）；「组在但某方法没实现」由各包的闭环判据守。

// ── **没有豁免表**：这条判据的正确值是 0，差集里的每一项都要么补解析、要么修装配。
//
// 之前这里有 4 条具名豁免（`$events` / `remote.mux` / `sessionReferenceResolver` / `sessionStatus`）。
// 前两条是**过期登记**：它们各自有 route 认领，差集里根本不会出现；后两条是**解析缺口**——认领者是
// 上游插件自带的 `@Remote` 方法，我们的行只 `fromCordis` 挂住那个上游类。缺口补在解析侧：
// `remote-claims.ts` 现在把「行挂载了上游类」本身记成一条认领（`kind: "mount"`），组名由汇总器从
// 上游那个包声明的 namespace 解析。**缺口不是豁免理由**。

// ── 前后端友好（契约 / 端点面）：这两面两端共用，出现「前端装不了」的东西就是把宿主拖进浏览器。
//
// 这一节是「**前后端友好**」的可执行定义：契约 / 端点面里出现下面两类就红。为什么它比「值边」更本质——
// 值边只判上游包里有什么，这两条判的是**这一面自己贴了什么**：一个 `node:fs` 的 `import type` 就足以
// 说明这个面在设计上依赖宿主，前端拿到的那份 d.ts 也就跟着废了。

/**
 * 是不是 `node:` 内置模块（`node:fs` / `node:crypto` …，**含 `import type` 形态**）。
 *
 * 为什么类型形态也红：类型面里出现 `node:`，说明这一面设计上就贴了宿主（前端没有那份 d.ts）。
 * @param specifier 说明符原文。
 */
export function isNodeBuiltinSpecifier(specifier: string): boolean {
  return specifier.startsWith("node:");
}

/**
 * 后端专属的上游包前缀：它们只有宿主侧能装（子进程 / 原生模块 / 执行器 / cordis 运行期）。
 *
 * **新增后端专属包时要补进这张单子**。判据按前缀匹配（`<prefix>`、`<prefix>/*`、`<prefix>-*`），
 * 所以 `dsh-subprocess-local` / `dsh-shell-env` / `cordis-plugin-*` 都被这里的三条覆盖。
 * 类型形态不单独拦：这些包一旦在类型面引到 `node:`，闭包里就出现 `node:`，由 {@link isNodeBuiltinSpecifier} 当场红。
 */
export const BACKEND_ONLY_UPSTREAM_PREFIXES: readonly string[] = [
  "@deepseek-ai/dsh-subprocess",
  "@deepseek-ai/dsh-native",
  "@deepseek-ai/dsh-shell",
  "@deepseek-ai/cordis",
];

/**
 * 是不是后端专属的上游包（**运行期形态**出现在契约 / 端点面上即红）。
 * @param specifier 说明符原文。
 */
export function isBackendOnlyUpstreamSpecifier(specifier: string): boolean {
  return BACKEND_ONLY_UPSTREAM_PREFIXES.some(
    (prefix) =>
      specifier === prefix ||
      specifier.startsWith(prefix + "/") ||
      specifier.startsWith(prefix + "-"),
  );
}

// ── 引上游必须有类型守卫（契约面）：`abstract class` 投影上游服务时，光有 import 不算对齐。
//
// 守卫生效的三种写法，取任一即可：
//   `AssertCoveredStrict<上游, 我们>`（上游每个成员都要有对应项——**双向对齐**的那一半）
//   `AssertWireFace<…>`（wire 面：形参与返回双向）
//   `implements <上游接口>`（**单向**：我们的类满足上游那个位置；它看不见「上游多了一个成员」）。
//
// 所以：依赖双向对齐的契约（成员集合本身就是契约、或令牌要被上游当实现注入）必须另有 `AssertCoveredStrict`；
// 只是「能塞进上游那个位置」的，`implements` 够。
//
// **守卫按类核**：一个文件里常有好几个投影类，其中一条 `AssertCoveredStrict<上游, A>` 只对 A 生效——
// 「文件里有守卫」就放行整份文件的话，新加的第三个类会静默通过（这就是「文件级短路」，已删）。

/**
 * 「投影」用法的记号：拿上游符号做投影 / 索引 / 实现（`Parameters<上游[…]`、`ReturnType<上游[…]`、
 * `上游["method"]`、`typeof 上游`）。
 *
 * **只在签名里当类型用**（`attach(sessionId: SessionId)`）不算投影：上游没有对应的服务，那一面是本仓自有的
 * 端口（`dsh-session` 的 `SessionWorkspace` 就是），给它套 `AssertCoveredStrict` 反而是错的抽象。
 * @param local 上游 import 的本地名。
 */
function projectionPatternOf(local: string): RegExp {
  return new RegExp(
    "Parameters<\\s*" +
      local +
      "\\[|ReturnType<\\s*" +
      local +
      "\\[|\\b" +
      local +
      "\\[\\s*['\"]|typeof\\s+" +
      local +
      "\\b",
    "u",
  );
}

/**
 * 这个类自己的守卫在不在：`AssertCoveredStrict<上游, 类名>` / `AssertWireFace<…, 类名>`，
 * 或 `class 类名 implements 上游`。
 * @param text 文件原文。
 * @param name 类名。
 * @param upstreamLocals 上游 import 的本地名。
 * @returns 有没有守卫。
 */
function guardedClassOf(text: string, name: string, upstreamLocals: ReadonlySet<string>): boolean {
  // 实参里可能有嵌套尖括号（`AssertCoveredStrict<Omit<ToolRuntime, "registrations">, ToolRegistry>`）：
  // 所以按「窗口内出现类名」判，而不是 `[^>]*`。
  const asserted = new RegExp(
    "Assert(?:CoveredStrict|WireFace)<[\\s\\S]{0,200}?\\b" + name + "\\b",
    "u",
  ).test(text);
  if (asserted) return true;
  const implemented = new RegExp("class\\s+" + name + "\\b[^{]*\\bimplements\\b[^{]*\\b", "u").exec(
    text,
  );
  const clause = implemented?.[0];
  if (clause === undefined) return false;
  return [...upstreamLocals].some((local) => new RegExp("\\b" + local + "\\b", "u").test(clause));
}

/**
 * 这个文件里「有成员且**投影**上游的 `abstract class`」哪些缺类型守卫（**全部**，不是第一个）。
 *
 * 守卫三种写法取任一（`AssertCoveredStrict<…>` / `AssertWireFace<…>` / `implements <上游接口>`）：
 * `implements` 只算**单向**（我们的类满足上游那个位置），看不见「上游多了一个成员」；依赖双向对齐的契约
 * （成员集合本身就是契约、或令牌要被上游当实现注入）必须另有 `AssertCoveredStrict`。
 * 空类（`{}`）是**令牌**（服务/事件 key），不是投影；只在签名里用上游类型的自有端口也不算投影。
 * @param text 文件原文。
 * @param upstreamLocals 从 `@deepseek-ai/*` 引进来的**本地名**（`import { A as B }` 记 B）。
 * @returns 缺守卫的类名（按出现顺序；不需要守卫时为空数组）。
 */
export function unguardedProjectionsOf(
  text: string,
  upstreamLocals: ReadonlySet<string>,
): readonly string[] {
  if (upstreamLocals.size === 0) return [];
  const missing: string[] = [];
  for (const match of text.matchAll(/export abstract class (\w+)[^{]*\{([\s\S]*?)\n\}/gu)) {
    const [, name, body] = match;
    if (name === undefined || body === undefined || body.trim() === "") continue;
    if (guardedClassOf(text, name, upstreamLocals)) continue;
    if ([...upstreamLocals].some((local) => projectionPatternOf(local).test(body)))
      missing.push(name);
  }
  return missing;
}

// ── 判据 D：**用了但没声明**（判据 3「声明未用」的反面）
//
// 一个裸说明符在**对应区段**里有没有声明，取决于用它的文件是生产还是测试：
//
// | 来源 | 必须声明在 | 理由 |
// | --- | --- | --- |
// | 生产文件（`src/**`，排除 `__tests__` / `src/testing`） | `dependencies` 或 `peerDependencies` | 装发布包的人拿到的就是这两份 |
// | 测试文件（`__tests__` / `src/testing`） | `devDependencies`（或 `dependencies`） | 只在开发期用 |
//
// **声明位置不对也算违规**：生产文件用一个只声明在 `devDependencies` 的包，本仓 install 后能跑（根 install
// 装上了），用户装发布包时那个 import 解析不到。这是「本仓能跑 / 发布了就散」的典型形态。
//
// 这条判据为什么不设基线：它抓的是**每一处新引入的隐式依赖**。设了基线，新漏的那一条会被老的 N 条掩护掉，
// `devDependencies` 也就重新变成「谁想加就加」的自由区。

/** 判据 D 的一处引用（由包的扫描侧收集，按 `import` / `export … from` / `import()` 逐处）。 */
export interface UseOf {
  /** 文件路径（包内相对或绝对都行：只有「是不是测试文件」这一点被读）。 */
  readonly file: string;
  /** 说明符原文。 */
  readonly specifier: string;
  /** 1 起的行号。 */
  readonly line: number;
  /** 该行原文（报告里带上下文）。 */
  readonly text: string;
}

/** 一条「用了但没声明」的结论。 */
export interface UndeclaredUse {
  /** 包名。 */
  readonly name: string;
  /** 问题措辞（缺哪一份声明、声明位置错在哪）。 */
  readonly problem: string;
  /** 全部证据（同一包名的多处引用）。 */
  readonly uses: readonly UseOf[];
}

/**
 * 这份文件是不是**测试文件**（`__tests__/**` 与 `src/testing/**`）：两者都只在开发期跑。
 * @param file - 文件路径（Windows 分隔符也认）。
 * @returns 是不是测试文件。
 */
export function isTestSource(file: string): boolean {
  return isTestPath(file) || /(^|[\\/])src[\\/]testing[\\/]/u.test(file);
}

/**
 * 这个说明符是不是**外部依赖**（要落到 `package.json` 的那一类）。
 *
 * 不判的都不产生声明义务：相对路径 / 绝对路径 / `node:` 内建 / `#` 内部导入 / 协议说明符（`virtual:` 这类
 * 虚拟模块）/ 自引用（`@morlay/<本包>`，`keepReason` ② 的那一类——它不是外部依赖）。
 * @param specifier - 说明符原文。
 * @param self - 本包的包名。
 * @returns 是不是外部依赖。
 */
export function isExternalSpecifier(specifier: string, self: string): boolean {
  if (!isBareSpecifier(specifier) || specifier.includes(":")) return false;
  return packageNameOf(specifier) !== self;
}

/**
 * 裸说明符对应的 DefinitelyTyped 包名（`mdast` → `@types/mdast`；作用域包按 DT 的 `@types/<scope>__<name>`）。
 * @param name - 包名（`packageNameOf` 的结果）。
 * @returns `@types` 包名。
 */
function typesPackageOf(name: string): string {
  return name.startsWith("@") ? "@types/" + name.slice(1).replace("/", "__") : "@types/" + name;
}

/**
 * 判据 D 的结论：这些引用里哪些包名在**对应区段**缺声明。
 *
 * 按「包名 + 问题」合并（同一个包在十个文件里用，报告一行，证据列前几处）：判据要的是「缺哪一份声明」，
 * 不是「缺了多少次」——按次数报会让人以为要改十处，其实只改一行 `package.json`。
 * @param input - 本包包名、三份依赖区段、全部引用。
 * @returns 结论（按包名排序）。
 */
export function undeclaredUsesOf(input: {
  readonly self: string;
  readonly sections: {
    readonly dependencies: readonly string[];
    readonly devDependencies: readonly string[];
    readonly peerDependencies: readonly string[];
  };
  readonly uses: readonly UseOf[];
}): readonly UndeclaredUse[] {
  const { sections } = input;
  const found = new Map<string, { name: string; problem: string; uses: UseOf[] }>();
  for (const use of input.uses) {
    if (!isExternalSpecifier(use.specifier, input.self)) continue;
    const name = packageNameOf(use.specifier);
    const declared = {
      dependencies: sections.dependencies.includes(name),
      devDependencies: sections.devDependencies.includes(name),
      peerDependencies: sections.peerDependencies.includes(name),
    };
    // `@types/<x>` 的对应关系：这不是豁免，是 TypeScript 的解析规则本身——`@types/mdast` 声明的就是
    // `module "mdast"`。裸说明符 `x` 没有自己的声明、但 `@types/x` 在清单里 → 不红（unified 生态的
    // 标准写法就是 `import type { Root } from "mdast"` 只声明 `@types/mdast`，`mdast-util-*` 全这么写）。
    // **只放行 import 侧**：`@types/x` 本身仍按「声明未用」判（`keepReason` 的 ③），不替类型包找理由。
    // 范围只有这一条对应关系，不扩到别的包。
    const typesDeclared = [
      sections.dependencies,
      sections.devDependencies,
      sections.peerDependencies,
    ].some((list) => list.includes(typesPackageOf(name)));
    if (
      typesDeclared &&
      !declared.dependencies &&
      !declared.devDependencies &&
      !declared.peerDependencies
    ) {
      continue;
    }
    const problem = declarationProblemOf({ testFile: isTestSource(use.file), declared });
    if (problem === undefined) continue;
    const key = name + "  " + problem;
    const hit = found.get(key) ?? { name, problem, uses: [] };
    hit.uses.push(use);
    found.set(key, hit);
  }
  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * 判据 D 的单处结论：这个包名在「这份文件 + 这些区段」下缺哪种声明。
 * @param input - 是不是测试文件、三份区段里有没有它。
 * @returns 问题措辞；声明齐全时 `undefined`。
 */
function declarationProblemOf(input: {
  readonly testFile: boolean;
  readonly declared: {
    readonly dependencies: boolean;
    readonly devDependencies: boolean;
    readonly peerDependencies: boolean;
  };
}): string | undefined {
  const { testFile, declared } = input;
  if (testFile) {
    if (declared.dependencies || declared.devDependencies) return undefined;
    return declared.peerDependencies
      ? "只声明在 peerDependencies（测试文件要 devDependencies）"
      : "没声明（测试文件要 devDependencies）";
  }
  if (declared.dependencies || declared.peerDependencies) return undefined;
  return declared.devDependencies
    ? "只声明在 devDependencies（生产文件要 dependencies / peerDependencies：装发布包的人解析不到）"
    : "没声明（生产文件要 dependencies 或 peerDependencies）";
}
