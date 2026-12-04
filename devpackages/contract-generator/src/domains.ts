// **分域映射**：上游包 → 本仓包。这是「哪个上游面由谁承载」的唯一事实源。
//
// 为什么不能拿 `peerDependencies` 当真相源：它记录的恰恰可能是**错的现状**。实测反例——
// `Subprocess` 契约住在 `dsh-shell`，而 `dsh-sandbox` / `dsh-ptc` / `dsh-conversation` 都从
// `@morlay/dsh-shell` 取它；`peerDependencies` 忠实记录了这个错位，照它生成就会把错误固化。
//
// 这份映射是**人的判断**，判据只校验它自洽：
//   - 每个上游包必须在 `package-exports.json` 里（拼错要报错）；
//   - 每个上游包至少有一个面（`contextServices` 任一非空，或 `hasRemoteFace`），否则映射多余。

/** 一个分域条目：上游包由本仓哪个包承载。 */
export interface DomainEntry {
  /** 上游包名（`@deepseek-ai/<pkg>`）。 */
  readonly upstream: string;
  /** 本仓承载它的包名（`@morlay/<pkg>`）。 */
  readonly owner: string;
  /**
   * 生成什么面。缺省按清单推：有 `contextServices` 生成 contract、有 `hasRemoteFace` 生成 endpoint。
   * 只在**要覆盖推断**时写（比如某一侧我们决定不承载）。
   */
  readonly faces?: readonly ("contract" | "contract-client" | "endpoint")[];
  /**
   * `Context` 键 → 契约类名（**覆盖**缺省推导）。
   *
   * **值 = 上游类型名**（除非撞名）。缺省就是 `Context` 里那个键的类型名——
   * `agents` → `AgentRegistry`、`fs` → `FileSystem`、`shell` → `ShellExecutor`。
   * 上游本来就给了有语义的名字，那**不是猜，是读**；用键推 PascalCase（`Agents` / `Fs`）是主动丢信息。
   *
   * **三个例外**（必须写一行理由）：
   *   ① 上游名带 `Service` / `Runtime` / `Registry` 后缀、读起来像实现类；
   *   ② 上游名是复数 / 集合词、与「一堆东西」分不开；
   *   ③ 上游名与本仓已有符号撞名。
   *
   * 除此之外**不写覆盖**。注意：`Service` / `Runtime` / `Registry` 后缀在「上游就是普通服务类」时
   * 不是「像实现类」，是上游的命名习惯——只有当一个包里同时有 `XxxService` 与 `Xxx` 时才会误解。
   * **判断依据是看那个包怎么命名它的其他类型，不是看到后缀就改。**
   */
  readonly contractNames?: Readonly<Record<string, string>>;
  /**
   * `Context` 键 → 契约形态（**覆盖**缺省）。
   *
   * 判据是**我们替不替代这个服务面**，不是「上游那个类 abstract 不 abstract」：
   *
   * - `project`（**缺省**）：我们**替它实现**这个面——消费方注入我们的契约、我们提供实现。
   *   逐成员投影 + 覆盖守卫。
   * - `wrap`：上游那个类**要有人 `new`**（`ClientTerminals` 就是），我们只给它一个令牌。
   *   单成员包装，**不写守卫**（包装的是整个实例，成员对不上是必然的）。
   *
   * 为什么不能用 `abstract` 判：`ShellEnvRegistry` 与 `ClientTerminals` **都是具体类**，
   * 但前者要 `project`（`ShellEnv` 契约替代它的服务面）、后者要 `wrap`。同一个事实两种处置，
   * 只能由人写。
   */
  readonly contractShapes?: Readonly<Record<string, "project" | "wrap">>;
  /**
   * `Context` 键 → `wrap` 那一支的包装字段名（`webTerminals` → `terminals`）。
   *
   * **per-key**：一个上游包可能同时有要 `wrap` 和要 `project` 的键
   * （`dsh-api-terminal-controller` 的 `terminalController` 与 `webTerminals`），
   * 一条包级的字段名不够用。写了 `wrap` 却没给字段名 → 校验报错。
   */
  readonly wrappedFields?: Readonly<Record<string, string>>;
  /**
   * 这些 `Context` 键**只生成 endpoint、不生成 contract**。
   *
   * `terminalController` 就是：它是 `remote.terminal` 组的**宿主**，我们只给它生成 endpoint
   * （整组转发给上游），**本仓没有任何类实现 `TerminalController` 这一面**。
   * 给它生成契约只会得到 `abstract readonly terminals: TerminalController` 这种自己包自己的怪东西。
   */
  readonly noContract?: readonly string[];
  /**
   * 该上游包要**转出**的类型（`export type { A, B } from "<上游>"`）。
   *
   * 为什么必须显式：契约面是**门面**，门面上摆什么必须是人的意图。自动转出全部类型会摆一堆没人用的。
   * 但漏一个就是编译错（TS2305），而错误发生在**消费方**、离这里很远。
   *
   * 所以有兜底：生成器会读该文件在 **git HEAD** 的内容，把手写版里已有、而这里没声明的转出
   * **一并带出**，并留 `// TODO: 确认是否仍需转出` —— 不会漏，且暴露遗留（那份清单交人决定留不留）。
   */
  readonly typeReexports?: Readonly<Record<string, readonly string[]>>;
  /**
   * 事件名 → 类名（**覆盖**缺省 PascalCase）。
   *
   * 缺省是事件名的 PascalCase 且**不去复数**（`tools/execute` → `ToolsExecute`），
   * 而手写的类名是 `ToolExecute`（去了 s）——那是自然语言判断，机器不猜，人写例外。
   * 与 `contractNames` / `contractShapes` / `wrappedFields` 同一套手法。
   */
  readonly eventNames?: Readonly<Record<string, string>>;
}

/**
 * 分域表（**只写已确认正确的**）。
 *
 * 迁移逐步做：这张表先放已经想清楚的，其余的随迁移补。`Subprocess` 归 `dsh-subprocess`
 * 是用户定的（上游它本来就是独立包，`Context` 键 `subprocess`）。
 */
export const DOMAINS: readonly DomainEntry[] = [
  // @morlay/dsh-agent —— 12 个上游包
  {
    upstream: "@deepseek-ai/dsh-agent",
    owner: "@morlay/dsh-agent",
    // 缺省 PascalCase 会推成 `AgentRequest`——手写版就是它，无需覆盖。此处留空示范：
    // 只有与手写版不同的才写 `eventNames`。
  },
  { upstream: "@deepseek-ai/dsh-agent-default-model", owner: "@morlay/dsh-agent" },
  { upstream: "@deepseek-ai/dsh-agent-preset-registry", owner: "@morlay/dsh-agent" },
  { upstream: "@deepseek-ai/dsh-deepseek-llm-api-extensions", owner: "@morlay/dsh-agent" },
  { upstream: "@deepseek-ai/dsh-launch-environment", owner: "@morlay/dsh-agent" },
  { upstream: "@deepseek-ai/dsh-llm", owner: "@morlay/dsh-agent" },
  { upstream: "@deepseek-ai/dsh-llm-pi-ai", owner: "@morlay/dsh-agent" },
  { upstream: "@deepseek-ai/dsh-mcp-client", owner: "@morlay/dsh-agent" },
  { upstream: "@deepseek-ai/dsh-mcp-resources", owner: "@morlay/dsh-agent" },
  { upstream: "@deepseek-ai/dsh-subagent", owner: "@morlay/dsh-agent" },
  { upstream: "@deepseek-ai/dsh-system-prompt", owner: "@morlay/dsh-agent" },
  { upstream: "@deepseek-ai/dsh-tools", owner: "@morlay/dsh-agent", eventNames: {"tools/execute":"ToolExecute","tools/change":"ToolChange"} },
  { upstream: "@deepseek-ai/dsh-working-directory", owner: "@morlay/dsh-agent" },
  // @morlay/dsh-agent-loop —— 3 个上游包
  { upstream: "@deepseek-ai/dsh-agent-loop", owner: "@morlay/dsh-agent-loop" },
  { upstream: "@deepseek-ai/dsh-spill", owner: "@morlay/dsh-agent-loop" },
  { upstream: "@deepseek-ai/dsh-tool-subagent", owner: "@morlay/dsh-agent-loop" },
  // @morlay/dsh-agent-team —— 1 个上游包
  { upstream: "@deepseek-ai/dsh-agent-team", owner: "@morlay/dsh-agent-team" },
  // @morlay/dsh-attachment —— 1 个上游包
  { upstream: "@deepseek-ai/dsh-attachment", owner: "@morlay/dsh-attachment" },
  // @morlay/dsh-auth —— 2 个上游包
  { upstream: "@deepseek-ai/dsh-authorization", owner: "@morlay/dsh-auth" },
  { upstream: "@deepseek-ai/dsh-deepseek-auth", owner: "@morlay/dsh-auth" },
  // @morlay/dsh-command —— 2 个上游包
  { upstream: "@deepseek-ai/dsh-client-ui-commands", owner: "@morlay/dsh-command" },
  {
    upstream: "@deepseek-ai/dsh-commands",
    owner: "@morlay/dsh-command",
    // 语义名：`commands` 推成 `Commands` 与「集合」分不开，`CommandRegistry` 表达了「这是注册表」。
    // **例外①**：上游类型名 `CommandRuntime` 的 `Runtime` 后缀读起来像实现类，
    // 而这一面是「谁能登记命令」的注册表 → 换成语义名 `CommandRegistry`（手写版就是它）。
    contractNames: { commands: "CommandRegistry" },
  },
  // @morlay/dsh-compaction —— 2 个上游包
  { upstream: "@deepseek-ai/dsh-compaction", owner: "@morlay/dsh-compaction" },
  { upstream: "@deepseek-ai/dsh-compaction-tool-result-pruner", owner: "@morlay/dsh-compaction" },
  // @morlay/dsh-conversation —— 15 个上游包
  { upstream: "@deepseek-ai/dsh-client-ui-chat", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-client-ui-conversation", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-client-ui-file-actions", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-client-ui-input-trigger", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-client-ui-model-selection", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-client-ui-session", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-client-ui-session-status", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-client-ui-sidebar-documentpreview", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-client-ui-tool", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-client-ui-trajectory", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-client-ui-workspace", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-file-reference", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-session-reference", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-session-title", owner: "@morlay/dsh-conversation" },
  { upstream: "@deepseek-ai/dsh-workspace-changes", owner: "@morlay/dsh-conversation" },
  // @morlay/dsh-fs —— 1 个上游包
  {
    upstream: "@deepseek-ai/dsh-fs",
    owner: "@morlay/dsh-fs",
    // 语义名优先：`fs` 推成 `Fs` 太短，`FileSystem` 表达了「这是文件系统面」。
    eventNames: {
      "fs/write-intent": "FsWriteIntentEvent",
      "fs/edit-intent": "FsEditIntentEvent",
      "fs/delete-intent": "FsDeleteIntentEvent",
    },
  },
  // @morlay/dsh-job —— 2 个上游包
  { upstream: "@deepseek-ai/dsh-api-job-controller", owner: "@morlay/dsh-job" },
  { upstream: "@deepseek-ai/dsh-jobs", owner: "@morlay/dsh-job" },
  // @morlay/dsh-permission —— 4 个上游包
  { upstream: "@deepseek-ai/dsh-cua", owner: "@morlay/dsh-permission" },
  { upstream: "@deepseek-ai/dsh-permission-presets", owner: "@morlay/dsh-permission" },
  { upstream: "@deepseek-ai/dsh-user-approval", owner: "@morlay/dsh-permission" },
  { upstream: "@deepseek-ai/dsh-user-questions", owner: "@morlay/dsh-permission" },
  // @morlay/dsh-ptc —— 1 个上游包
  { upstream: "@deepseek-ai/dsh-ptc-runtime", owner: "@morlay/dsh-ptc" },
  { upstream: "@deepseek-ai/dsh-tool-registry-ptc", owner: "@morlay/dsh-ptc" },
  // @morlay/dsh-sandbox —— 2 个上游包
  { upstream: "@deepseek-ai/dsh-sandbox", owner: "@morlay/dsh-sandbox" },
  { upstream: "@deepseek-ai/dsh-sandbox-policy", owner: "@morlay/dsh-sandbox" },
  // @morlay/dsh-session —— 7 个上游包
  { upstream: "@deepseek-ai/dsh-api-session-controller", owner: "@morlay/dsh-session" },
  { upstream: "@deepseek-ai/dsh-session", owner: "@morlay/dsh-session", eventNames: {"session/created":"SessionCreated","session/event":"SessionEventAppended","session/flush":"SessionFlush","session/disposed":"SessionDisposed"} },
  { upstream: "@deepseek-ai/dsh-session-projection", owner: "@morlay/dsh-session" },
  { upstream: "@deepseek-ai/dsh-session-projection-cache", owner: "@morlay/dsh-session" },
  { upstream: "@deepseek-ai/dsh-session-query", owner: "@morlay/dsh-session" },
  { upstream: "@deepseek-ai/dsh-session-query-sqlite", owner: "@morlay/dsh-session" },
  { upstream: "@deepseek-ai/dsh-token-meter", owner: "@morlay/dsh-session" },
  // @morlay/dsh-session-persistence —— 1 个上游包
  { upstream: "@deepseek-ai/dsh-session-persistence", owner: "@morlay/dsh-session-persistence" },
  // @morlay/dsh-setting —— 1 个上游包
  { upstream: "@deepseek-ai/dsh-api-settings-controller", owner: "@morlay/dsh-setting" },
  // @morlay/dsh-shell —— 3 个上游包
  { upstream: "@deepseek-ai/dsh-api-terminal-controller", owner: "@morlay/dsh-shell", contractShapes: {"webTerminals":"wrap"}, wrappedFields: {"webTerminals":"terminals"}, noContract: ["terminalController"] },
  { upstream: "@deepseek-ai/dsh-shell", owner: "@morlay/dsh-shell" },
  { upstream: "@deepseek-ai/dsh-shell-env", owner: "@morlay/dsh-shell" },
  // @morlay/dsh-skill —— 1 个上游包
  { upstream: "@deepseek-ai/dsh-skill", owner: "@morlay/dsh-skill" },
  // @morlay/dsh-storage —— 2 个上游包
  { upstream: "@deepseek-ai/dsh-storage", owner: "@morlay/dsh-storage" },
  { upstream: "@deepseek-ai/dsh-storage-domain", owner: "@morlay/dsh-storage" },
  // @morlay/dsh-subprocess —— 1 个上游包
  { upstream: "@deepseek-ai/dsh-subprocess", owner: "@morlay/dsh-subprocess" },
  // @morlay/dsh-timeline —— 1 个上游包
  { upstream: "@deepseek-ai/dsh-timeline", owner: "@morlay/dsh-timeline" },
  // @morlay/dsh-upload —— 1 个上游包
  {
    upstream: "@deepseek-ai/dsh-client-file-upload",
    owner: "@morlay/dsh-upload",
    // **例外②**：上游类型名 `FileUploads` 是复数、与「一堆上传」分不开，
    // 而这一面是「上传的宿主服务」→ 换成 `FileUploadStore`（手写版就是它）。
    contractNames: { fileUploads: "FileUploadStore" },
  },
  // @morlay/dsh-web-access —— 1 个上游包
  { upstream: "@deepseek-ai/dsh-web", owner: "@morlay/dsh-web-access" },
  // @morlay/dsh-workspace —— 4 个上游包
  { upstream: "@deepseek-ai/dsh-api-workspace-controller", owner: "@morlay/dsh-workspace" },
  { upstream: "@deepseek-ai/dsh-api-workspace-files", owner: "@morlay/dsh-workspace" },
  { upstream: "@deepseek-ai/dsh-host-directory-picker", owner: "@morlay/dsh-workspace" },
  { upstream: "@deepseek-ai/dsh-workspace", owner: "@morlay/dsh-workspace" },
  // @morlay/zephyr-app —— 18 个上游包
  { upstream: "@deepseek-ai/dsh-api-gateway", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-api-remote-access", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-api-remotes", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-connection", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-locale", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-resources", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-shortcuts", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-ui-context-menu", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-ui-file-drag", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-ui-layout", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-ui-renderer", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-ui-responsive", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-ui-settings", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-ui-sidebar-right", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-client-ui-theme", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-credentials", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-settings", owner: "@morlay/zephyr-app" },
  { upstream: "@deepseek-ai/dsh-typert-protocol", owner: "@morlay/zephyr-app" },
] as const;
/** 本仓 scope（生成物里的包名用它拼）。 */
export const OUR_SCOPE = "@morlay";

/** 一条映射支持的三个面。 */
export type Face = "contract" | "contract-client" | "endpoint";

/**
 * 一个本仓包承载哪些上游包。
 * @param owner - 本仓包名（`@morlay/dsh-shell`）。
 * @returns 上游包条目（按上游包名排序）。
 */
export function upstreamsOf(owner: string): DomainEntry[] {
  return DOMAINS.filter((entry) => entry.owner === owner).sort((left, right) =>
    left.upstream.localeCompare(right.upstream),
  );
}

/**
 * 映射里出现的全部本仓包名（去重、排序）。
 * @returns 本仓包名列表。
 */
export function owners(): string[] {
  return [...new Set(DOMAINS.map((entry) => entry.owner))].sort();
}

/**
 * 本仓包名 → 目录名（`@morlay/dsh-shell` → `dsh-shell`）。
 * @param owner - 本仓包名。
 * @returns 目录名。
 */
export function directoryOf(owner: string): string {
  return owner.startsWith(OUR_SCOPE + "/") ? owner.slice(OUR_SCOPE.length + 1) : owner;
}

/**
 * **不承载契约面的上游包**（有 `contextServices`，但我们明确不做它的契约）。
 *
 * 为什么需要这张表：校验要求「有契约面的上游包必须有 owner」，而这三个是**我们明确不做**的
 * （不是遗漏）。理由写在这里，判据才能区分「漏了」与「不做」。
 *
 * **加进来必须写清理由**，且 `usage` 要能对上：
 *   - `uninstalled` = 上游有、我们没装；
 *   - `superseded` = 我们用自己的实现替代了。
 */
export const UNOWNED: Readonly<Record<string, string>> = {
  "@deepseek-ai/dsh-session-telemetry": "未使用（本仓的会话遥测走自己的 otel-logger 面）",
  "@deepseek-ai/dsh-workflow": "未使用——Goal / Workflow 编排链已整条 exclude",
  "@deepseek-ai/dsh-shared-texture": "已由框架层替代（usage=superseded，见 package-exports.json）",
};