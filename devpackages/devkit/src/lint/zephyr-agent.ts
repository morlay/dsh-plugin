// oxlint 插件：**agent 域的装配规则**（只在 `packages/agent/**` 与 `packages/agent-ex/**` 生效，
// 见 `.oxlintrc.json` 的 overrides）。
//
// 为什么是 lint 插件而不是 `just audit`：这些规则咬的是**写代码那一刻**的形态（`inject` 的目标、
// 文件住哪个面），写的时候红比事后扫一遍更有用；audit 保留跨包 / 需要全仓索引的那几条。
//
// 判据的 home 是 `.agents/standards/how-to-write.md` 的「域包的三层」与「面边界」。
//
// 本文件是 `.ts`：oxlint 的 JS 插件在 Node >= 22.18 上用原生类型剥离加载（本仓 `mise.toml` 固定
// node 26），所以插件本身可以写 TypeScript。

/** 一条违规（oxlint 的 lint 消息面，只写用到的字段）。 */
interface Report {
  readonly node: unknown;
  readonly message: string;
}

/** oxlint 传进来的上下文（只声明用到的那几个成员）。 */
interface RuleContext {
  report(descriptor: Report): void;
  /**
   * 当前文件的路径（ESLint 插件 API 的标准成员，oxlint 兼容实现）。
   *
   * **面相关规则要靠它**：override 的 `files` 只决定「哪些文件跑这套规则」，
   * 规则本身还得自己判「这个文件在哪个面」——否则 `server-face-only` 会把包根的文件也判红。
   */
  readonly filename?: string;
}

/** ESTree 节点的最小面（只读 `type` 与几个字段，判据不依赖完整 AST 类型）。 */
interface Node {
  readonly type?: string;
  readonly name?: string;
  readonly value?: unknown;
  readonly callee?: Node;
  readonly object?: Node;
  readonly property?: Node;
  readonly arguments?: readonly Node[];
  readonly superClass?: Node;
  readonly decorators?: readonly Node[];
  readonly expression?: Node;
  readonly source?: Node;
  readonly key?: Node;
}

/**
 * 这个调用是不是 `inject` / `inject.optional` / `inject.all`。
 * @param callee - `CallExpression.callee` 节点。
 * @returns 是注入调用时为 true。
 */
function isInjectCallee(callee: Node | undefined): boolean {
  if (callee?.type === "Identifier") return callee.name === "inject";
  if (callee?.type === "MemberExpression") {
    const isInject = callee.object?.type === "Identifier" && callee.object.name === "inject";
    const property = callee.property?.name;
    return isInject && (property === "optional" || property === "all");
  }
  return false;
}

/**
 * `inject(X)` 的 X 是不是一个**具体实现类**。
 *
 * 只按**命名约定**判：AST 层看不到 `abstract`，要判真得靠类型信息，而 lint 期拿不到跨文件声明。
 *
 * 后缀表收三类，每一类在本仓都是**必然可实例化**的实现：
 * - `Default` / `Impl` / `Row`：契约实现与端点行；
 * - `EndpointClient`：`@RemoteClient()` 的**客户端形态**（`XxxEndpointClient extends XxxEndpoint`）。
 *   它是实现在浏览器侧的落地，注入它同样是「把谁实现的写死在消费方」——只是规则第一版漏了这一类
 *   （用户指出 `dsh-shell/src/ui` 只改了一半时发现）。
 *
 * **`Service` 后缀故意不收**（宁可漏，不误报）：本仓有几个 `*Service` 是**契约本身**
 * （`SessionControllerService` 是 `abstract class`，在 `contract/api-session.contract.ts`；
 * `SettingService` 是 `Setting` 契约的别名导入）——只看后缀会把它们判红。
 * 要在 lint 期分出这两种，得跨文件查「有没有同名 `abstract class` 导出」，而 lint 是单文件、
 * 没有类型信息。**这部分漏报交给 `just audit`**（它能看全仓与类型）：由 audit 侧的同类判据兜。
 * @param name - 注入目标的标识符名。
 * @returns 像实现类时为 true。
 */
function looksLikeImplementation(name: string): boolean {
  return /(?:Default|Impl|Row|EndpointClient)$/u.test(name);
}

/**
 * 这个类声明的基类是不是 `extends <XxxEndpoint>` 形态（端点契约）。
 * @param base - `superClass` 节点。
 * @returns 是端点契约时为 true。
 */
function isEndpointBase(base: Node | undefined): boolean {
  if (base?.type !== "Identifier" || typeof base.name !== "string") return false;
  return base.name.endsWith("Endpoint");
}

/**
 * 一个节点上有没有某个名字的装饰器。
 * @param decorators - `decorators` 数组。
 * @param name - 装饰器名（`RemoteGroup` / `Injectable`）。
 * @returns 有则为 true。
 */
function hasDecorator(decorators: readonly Node[] | undefined, name: string): boolean {
  if (!Array.isArray(decorators)) return false;
  return decorators.some((decorator) => {
    const expression = decorator.expression;
    if (expression?.type === "Identifier") return expression.name === name;
    if (expression?.type === "CallExpression") return expression.callee?.name === name;
    return false;
  });
}

/**
 * 一个类声明是不是「端点契约的服务端实现」：自带 `@RemoteGroup()` 且 `extends <XxxEndpoint>`。
 * @param node - 类声明节点。
 * @returns 是则为 true。
 */
function isEndpointImplementation(node: Node): boolean {
  return hasDecorator(node.decorators, "RemoteGroup") && isEndpointBase(node.superClass);
}

/**
 * 一个类声明是不是「host 能力服务」：`@Injectable()` + `extends fromCordis(<上游插件>)` **单参**。
 *
 * 判据是**实参个数**，不是基类名：
 * - `fromCordis(A, B)`（两参）是**适配行**（契约 + 上游实现），A 是契约，属正规形态，不拦；
 * - `fromCordis(A)`（单参）把上游插件原样挂进本仓，A 就是上游类——那才是 host 能力服务，归**包根**。
 *
 * 上一版按「第一参不以 Endpoint 结尾」判，把两参适配行也一起判红了（`SessionControllerService` 这类
 * 契约名本就不以 Endpoint 结尾）。
 * @param node - 类声明节点。
 * @returns 是则为 true。
 */
function isHostCapabilityService(node: Node): boolean {
  if (!hasDecorator(node.decorators, "Injectable")) return false;
  return fromCordisArity(node.superClass) === 1;
}

/**
 * `extends fromCordis(...)` 的实参个数；不是这个形态时给 0。
 * @param node - 类声明的 `superClass` 节点。
 * @returns 实参个数。
 */
function fromCordisArity(node: Node | undefined): number {
  if (node?.type !== "CallExpression") return 0;
  if (node.callee?.name !== "fromCordis") return 0;
  return node.arguments?.length ?? 0;
}
/**
 * 文件在 `src/server/` 面吗。
 * @param filename - 当前文件路径（可能为绝对路径）。
 * @returns 在则为 true。
 */
function inServerFace(filename: string | undefined): boolean {
  if (typeof filename !== "string") return false;
  return /(^|[\\/])src[\\/]server[\\/]/u.test(filename.split("\\").join("/"));
}

/**
 * 文件名是 `*.endpoint.*` 吗（本仓的端点行命名判据）。
 *
 * 两种形态都要认：`terminal.endpoint.ts`（server 面的端点行）与 `x.endpoint.client.ts`
 * （ui 面的客户端形态）。上一版写成 `\\.endpoint\\.[a-z]+\\.tsx?$` 只认后者，前者永远匹配不上——
 * 于是 `session.endpoint.ts` / `session-reference-resolver.endpoint.ts` 被误判成 host 能力服务。
 * @param filename - 当前文件路径。
 * @returns 是则为 true。
 */
function isEndpointFile(filename: string | undefined): boolean {
  if (typeof filename !== "string") return false;
  return /[\\/][^\\/]+\.endpoint\.[^\\/]*\.tsx?$/u.test(filename.split("\\").join("/"));
}

/**
 * 文件在 `src/endpoint/` 面吗。
 * @param filename - 当前文件路径（可能为绝对路径）。
 * @returns 在则为 true。
 */
function inEndpointFace(filename: string | undefined): boolean {
  if (typeof filename !== "string") return false;
  return /(^|[\\/])src[\\/]endpoint[\\/]/u.test(filename.split("\\").join("/"));
}

/**
 * 文件在 `src/ui/` 或 `src/client/` 面吗（浏览器半）。
 * @param filename - 当前文件路径。
 * @returns 在则为 true。
 */
function inUiFace(filename: string | undefined): boolean {
  if (typeof filename !== "string") return false;
  const path = filename.split("\\").join("/");
  return path.includes("/src/ui/") || path.includes("/src/client/");
}
/** `@deepseek-ai/<pkg>/remote`（端点声明）。 */
const REMOTE_SPECIFIER = /^@deepseek-ai\/[^/]+\/remote$/u;

/** 插件对象。 */
export default {
  meta: { name: "zephyr-agent" },
  rules: {
    "server-face-only": {
      meta: {
        type: "problem",
        docs: {
          description:
            "src/server/ 只许两样：端点契约的服务端实现、api 注册行（host 能力服务归包根）",
        },
      },
      create(context: RuleContext) {
        return {
          ClassDeclaration(node: Node): void {
            // **只在 `src/server/` 面生效**：override 的 `files` 只管「这套规则跑哪些包」，
            // 面由规则自己判——否则包根的 host 能力服务（它们的正当位置）会一起被判红。
            if (!inServerFace(context.filename)) return;
            // ① 端点契约的实现：`@RemoteGroup()` + `extends <XxxEndpoint>`；
            //    **或者**文件名是 `*.endpoint.*`（本仓的端点行命名判据）——适配行（`extends fromCordis`）
            //    的第一参常常是**别人的契约类**（`SessionControllerService`），不以 `Endpoint` 结尾，
            //    只看基类名会把它们误判成 host 能力服务。
            if (isEndpointImplementation(node)) return;
            if (isEndpointFile(context.filename)) return;
            // ② host 能力服务（`@Injectable()` + `extends fromCordis(非 *Endpoint, …)`）：归**包根**。
            if (isHostCapabilityService(node)) {
              context.report({
                node,
                message:
                  "server/ 里出现了 host 能力服务（extends fromCordis(<非端点契约>, …)）：" +
                  "host 能力服务归**包根** src/*.service.ts。server/ 只许两样——" +
                  "端点契约的服务端实现（@RemoteGroup() + extends <XxxEndpoint>）与 api 注册行" +
                  "（typert.remotes.register(...) / registerRemoteGroup(...)）。",
              });
            }
          },
        };
      },
    },
    "remote-in-endpoint": {
      meta: {
        type: "problem",
        docs: {
          description:
            "@deepseek-ai/*/remote 是端点声明，只许在 src/endpoint/ 的 loadTypertRemote 里",
        },
      },
      create(context: RuleContext) {
        // **两条豁免**（都判「这个 import 的本地名被谁用作实参」）：
        //   ① `src/ui/**` 里作为 `$mount(...)` 实参的——那是「契约声明 descriptor + 入口服务自动挂」
        //      （s1）落地前**唯一**能挂上的方式，不是笔误；
        //   ② `src/server/**` 里作为 `typert.remotes.register(...)` 实参的——那是 api 注册行，
        //      正规形态（`terminal.endpoint.ts` 等就在做这件事）。
        // **不豁免 `__tests__`**：测试要构造上游产物该走 `remoteDescriptorsOf` 或引契约；
        // 真有必须引的，让它写一次性 `oxlint-disable-next-line` 并说明原因——那是显式的，不藏在豁免里。
        const check = (node: Node): void => {
          // 三处放行（**按面判**，单文件可判；判断「这个 import 被谁用作实参」要跨节点，
          // 而 oxlint 的 visitor 是逐节点的，硬做会引入一套自己的 AST 遍历）：
          //   ① `src/endpoint/`：`loadTypertRemote` 的唯一家；
          //   ② `src/ui/`：`$mount(上游REMOTE)` 是「契约声明 + 入口服务自动挂」落地前的唯一写法；
          //   ③ `src/server/`：`typert.remotes.register(上游REMOTE)` 是 api 注册行。
          if (
            inEndpointFace(context.filename) ||
            inUiFace(context.filename) ||
            inServerFace(context.filename)
          )
            return;
          const specifier = typeof node.source?.value === "string" ? node.source.value : "";
          if (!REMOTE_SPECIFIER.test(specifier)) return;
          context.report({
            node,
            message:
              specifier +
              " 是端点声明（typert remote 产物）：只该在 src/endpoint/ 的 loadTypertRemote 里出现。" +
              "契约声明绑定 + 入口服务统一挂载/登记之后，ui 的 $mount(...) 与 server 的 " +
              "typert.remotes.register(...) 都不再需要它。",
          });
        };
        return {
          ImportDeclaration: check,
          ExportNamedDeclaration: check,
        };
      },
    },
    "inject-contract": {
      meta: {
        type: "problem",
        docs: {
          description:
            "inject 的目标必须是契约（abstract class / InjectionToken），不许是具体实现类",
        },
      },
      create(context: RuleContext) {
        return {
          CallExpression(node: Node): void {
            if (!isInjectCallee(node.callee)) return;
            const target = node.arguments?.[0];
            if (target?.type !== "Identifier" || typeof target.name !== "string") return;
            if (!looksLikeImplementation(target.name)) return;
            context.report({
              node,
              message:
                `inject(${target.name}) 注入的是实现类：注入的目标必须是契约` +
                "（abstract class 或 InjectionToken）。把这条能力补到它实现的契约上，" +
                "或另立一个契约——实现类只该出现在装配清单里。",
            });
          },
        };
      },
    },
  },
};