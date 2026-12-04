// 装配面：**只认 provider 清单**。业务能力一律来自各包的 `provideXxx()`；装配面自己只剩下三样东西：
//   1. 需要部署值的域（`provideXxx(configure(实现类, {...}))`，路径/档位这类只有启动器知道的事实）；
//   2. 应用级的两个 Provider（`deploymentProviders` 末尾，需要应用配置）；
//   3. framework 链：运行时（`@morlay/zephyr-app` 的 `provideXxx()`）。
//
// **开发态与生产态的那几行不在这里**：形态由启动器注入（`zephyr dev` 叠 `devProviders()`，
// build 把 `productionProviders()` 写进 `bootstrap.mjs`），应用源码零形态痕迹。
//
// 装配面**不写补洞行**：客户端会调而宿主没有的端点，缺什么就把对应域装起来。
//
// 分十组而不是一个长数组：每组是一个装配单元（「会话」「任务」「工具」…），读的人按组找，
// 顺序只在 `customProvidersOf` 里出现一次（依赖顺序：提供方在前）。
//
// `LaunchEnvironment` 不在这里：它的读者是按上游服务名取值的 `launchEnvironmentOf(ctx)`，
// 而本装配里用到它的 `llm-deepseek-account` 行不在装配中，装上来没有任何读者。
import { configure, without, type ProviderEntry } from "@morlay/zephyr";
import {
  AppEnvDefault,
  provideApiGateway,
  provideAppEnv,
  provideConnection,
  provideMuxServer,
  provideLoggerExporter,
  provideRemoteAccess,
  provideRemoteGroups,
  provideTypert,
  provideWeb,
} from "@morlay/zephyr-app";
import { provideAgent } from "@morlay/dsh-agent";
import { provideLlmEndpoint } from "@morlay/dsh-agent/server";
import { provideAgentInstruction } from "@morlay/dsh-agent-instruction";
import { provideAttachment } from "@morlay/dsh-attachment";
import { provideAuth } from "@morlay/dsh-auth/server";
import { provideAgentLoop } from "@morlay/dsh-agent-loop";
import { ToolExecutorNative } from "@morlay/dsh-agent-loop/server";
import { provideCommand } from "@morlay/dsh-command/server";
import { provideCommandCompact, provideCompactionBasic } from "@morlay/dsh-compaction";
import { provideJob } from "@morlay/dsh-job/server";
import { provideJobIdleGuard } from "@morlay/dsh-job";
import { PERMISSION_PRESETS, type PermissionMode } from "@morlay/dsh-permission";
import { provideAskUserTool, providePermissionFor } from "@morlay/dsh-permission/server";

import { providePtc } from "@morlay/dsh-ptc";
import { provideConfigurableSandbox } from "@morlay/configurable-sandbox";
import {
  FsSandbox,
  SandboxDefault,
  SandboxPolicyDefault,
  provideFsTools,
  provideSandbox,
} from "@morlay/dsh-sandbox";
import { provideWorkspaceFiles } from "@morlay/dsh-workspace/server";
import { provideTokenMeter } from "@morlay/dsh-session/server";
// 会话端点那一面属对话域（随 ui 一起从 session 搬来）。
import { provideConversationServer } from "@morlay/dsh-conversation/server";
import {
  provideSessionPersistence,
  SessionPersistenceDefault,
} from "@morlay/dsh-session-persistence";
import { SessionQuerySqlite } from "@morlay/dsh-session";
import { SessionPersistenceRdb } from "@morlay/session-rdb";
import { provideBetterSession } from "@morlay/session-rdb/server";
import { provideSessionMode, provideSessionModeEndpoints } from "@morlay/session-mode";
import { UiSettingsPreferences, UiThemeSchema } from "@morlay/zephyr-app";
import { provideSessionTitle, provideSessionTitleLlm } from "@morlay/dsh-conversation/server";
import { provideLlmProviders } from "@morlay/dsh-agent";
import { LlmPiAi } from "@morlay/dsh-agent";
import { provideSetting } from "@morlay/dsh-setting/server";
import { provideShell, provideTerminal } from "@morlay/dsh-shell/server";
import { provideSubprocess } from "@morlay/dsh-subprocess/server";
import { provideSkill, SkillCatalogRow } from "@morlay/dsh-skill/server";
import { StorageDomainDefault, provideStorage } from "@morlay/dsh-storage";
import { provideAgentUse } from "@morlay/agent-use";
import { provideAgentTeam } from "@morlay/dsh-agent-team/server";
import { provideDeliverables } from "@morlay/dsh-conversation/server";
import { provideUpload } from "@morlay/dsh-upload/server";
import { provideToolWeb, provideWebAccess } from "@morlay/dsh-web-access/server";
import { provideWorkspace } from "@morlay/dsh-workspace/server";
import { WorkingDirectoryDefault } from "@morlay/dsh-agent";
import { provideWorkingDirectory } from "@morlay/dsh-agent/server";
import { resolve } from "node:path";

/**
 * 部署参数：**三项路径全由启动器给**（不读 `process.cwd()`、不向上找目录）。
 *
 * 三者是三个事实，别合并：`profileDir` 是装配根（依赖解析从它出发）、`defaultWorkingDirectory`
 * 是「用户从哪启动的」（agent、沙箱、终端都在这儿干活）、`dataDir` 是数据根。
 * 打包形态下它们互不相同：前两项一个在应用包内、一个在用户的项目目录。
 */
export interface CustomProvidersOptions {
  /** 装配根（`AppEnv.profileDir`）：dev 是工作区，打包形态是随包的 `Resources/runtime`。 */
  readonly profileDir: string;
  /** 数据根（`AppEnv.dataDir`，绝对路径）。 */
  readonly dataDir: string;
  /** 新会话 / agent 的起始目录（`AppEnv.defaultWorkingDirectory`）。 */
  readonly defaultWorkingDirectory: string;
}

// 权限档位名 → 档位：**由预设表自己的键生成**，不另抄一份名单（抄了就会与表漂开）。
const PERMISSION_MODES: Readonly<Record<string, PermissionMode>> = Object.fromEntries(
  Object.entries(PERMISSION_PRESETS).map(([name, spec]) => [name, spec.sandbox] as const),
);

/** 不认识的档位名：抛，不静默落默认（猜出来的档位会让权限悄悄降级）。 */
function unknownPermissionMode(raw: string): never {
  throw new Error(
    `DSH_PERMISSION_MODE 不是一个权限档位：${raw}（可选：${Object.keys(PERMISSION_MODES).join(" / ")}）`,
  );
}

// 权限档位也只在这里读一次：它同时写沙箱模式与批准策略两个开关。
const deployedPermissionMode = process.env.DSH_PERMISSION_MODE ?? "workspace-write";
const permissionMode =
  PERMISSION_MODES[deployedPermissionMode] ?? unknownPermissionMode(deployedPermissionMode);

/**
 * 入口清单：每组是一个装配单元，按依赖顺序（提供方在前）拼起来。
 * @param options - 部署参数（三项路径，由启动器给）。
 * @returns 完整的 provider 清单。
 */
export function customProvidersOf(options: CustomProvidersOptions): ProviderEntry[] {
  const { dataDir } = options;
  return [
    // 认凭据的行放在最前：`connection` 行 mount 时就要 `Credentials` 的**面**（适配行的面在它自己的
    // mount 之后才绑上，排在后面就会拿到空壳——症状是 `credentials.modifyRecord is not a function`）。
    ...credentialsProviders(),
    ...frameworkProviders(),
    // 存储 hub 要排在会话域之前：会话的投影缓存 `onInit` 里就 `open` storage domain。
    ...storageProviders(dataDir),
    // 会话的**核心**行（store / 投影 / 查询 / 持久化 / 缓存 / 计量）：agent 域要它们的面。
    // 落盘的默认路径也从 `dataDir` 派生（`<dataDir>/sessions/sessions.sqlite`），见 `sessionCoreProviders`。
    ...sessionCoreProviders(dataDir),
    // agent 核心排在配置域之前：配置里的 LLM provider 行要 `Llm` 的面。
    ...agentProviders(),
    // 会话模式与注入面：模式定义、按会话收口（工具 / 技能 / policy / 三个注入开关）、PTC 骨架替换，
    // 以及子代理那两处中文文案的接管。它要 `AgentDirectory` 与 `SessionStore` / `SessionProjectionStore`，
    // 所以排在会话核心与 agent 域之后。
    ...provideSessionMode(),
    // wire 面：`sessionMode/*` 端点行（headless 清单不含它）。
    ...provideSessionModeEndpoints(),
    // 配置域要 `Llm`；会话的标题 / 日志 / 命令反馈行又要配置域的 `deepseekLlmApiExtensions`。
    ...settingsProviders(),
    ...sessionFeatureProviders(),
    ...instructionProviders(),
    ...environmentProviders(),
    ...uploadProviders(),
    ...taskProviders(),
    ...workspaceProviders(),
    // 会话端点（上游 `session/*` 控制器）：要 `fileUploads`、工作区注册表与会话三份 root 的面，
    // 所以排在它们之后（排前面时上游读到的 `ctx.workspaceRegistry` 是适配行的壳）。
    ...sessionEndpointProviders(),
    ...toolProviders(),
    ...deploymentProviders(options),
  ];
}

/**
 * framework 链：**运行时**（`@morlay/zephyr-app`）——"应用起来之后怎么服务"（web / connection / typert …）。
 *
 * 开发运行时与生产装配都**不在这里**：形态由启动器注入（设计 §四）——`zephyr dev` 把
 * `devProviders()` 叠在清单之前，build 把 `productionProviders()` 写进 `bootstrap.mjs`。
 * @returns provider 条目。
 */
function frameworkProviders(): ProviderEntry[] {
  return [
    ...provideWeb(),
    ...provideConnection(),
    ...provideTypert(),
    ...provideRemoteAccess(),
    ...provideApiGateway(),
    // remote 组的**唯一消费入口**：读全部 `@RemoteGroup` 声明，逐个注册执行面（`RemoteHandlers`）
    // 与 API 面（`Remote.$mount`）。紧跟 `provideApiGateway()`（它含 `RemoteHandlersDefault`）：
    // 入口服务对它只是 optional 依赖，拓扑排序本来就会把本行摆到后面，这里的位置是同层基准。
    // **没有它，自研组一个端点都不在表里**（浏览器调全是「没有实现」）。
    ...provideRemoteGroups(),
    // `/api/remote.mux` 的 upgrade：上游 api-gateway 不再自己注册（两份并存时先注册的先赢），
    // 由这一行接管并复用上游的 `RemoteStreamMuxServer`；没有它，浏览器的流式与 `$events` 全都没有载体。
    ...provideMuxServer(),
    ...provideLoggerExporter(),
  ];
}

/**
 * 会话域的核心行：存储 / 投影 / 查询 / 持久化 / 缓存 / 计量 / 检查点 / 宿主表。
 *
 * 下游（agent 域、配置域的 LLM 行）都按这里的面注入，所以它们必须在这一层全就位。
 */
function sessionCoreProviders(dataDir: string): ProviderEntry[] {
  return [
    // 落盘换成 RDB（`@morlay/session-rdb` 的实现）：官方 jsonl 那一行用 `without` 剔掉，
    // 同名的 `SessionPersistence` 服务由 RDB 实现接管。替换的是**实现**，契约与消费方都不动。
    // 库路径显式给：默认值虽然也从 `AppEnv.dataDir` 派生，但装配面把它写死在这里，
    // 读的人一眼能看到"会话库在哪"（测试传 tmpdir 时也就自动跟着走）。
    ...provideSessionPersistence(without(SessionPersistenceDefault)),
    ...provideBetterSession(
      configure(SessionPersistenceRdb, {
        type: "sqlite",
        path: resolve(dataDir, "sessions", "sessions.sqlite"),
      }),
    ),
    // 投影检查点**不装**官方的 KV 版（`provideSessionProjectionCache()`）：`provideBetterSession` 里的
    // RDB 版同名接管（`sessionProjectionCache`），两者同时装会抛
    // `service "sessionProjectionCache" has been registered`。检查点必须与会话日志同库同事务，
    // 撤回时才能按水位截断；KV 版是 json 后端时代的第二条写路径。
    ...provideTokenMeter(),
    // `provideSessionsHost()` 不装：它就是 `provideSession()` 的真 store 行，而 `provideSessionRemote()`
    // 已经带上了（同名服务注册两次会直接抛 `service "sessions" has been registered`）。
  ];
}

/**
 * 会话域的**特性**行：标题 / 日志 / 命令反馈 / 端点。
 *
 * 它们要配置域的 `deepseekLlmApiExtensions`（LLM 的 API 扩展注册表）与 agent 域的 `Llm`，
 * 所以排在配置域与 agent 域之后。
 */
function sessionFeatureProviders(): ProviderEntry[] {
  return [...provideSessionTitle(), ...provideSessionTitleLlm()];
}

/** agent 指令 / 压缩 / 技能 / 工具输出。 */
function instructionProviders(): ProviderEntry[] {
  return [
    ...provideAgentInstruction(),
    ...provideCompactionBasic(),
    ...provideCommandCompact(),
    // 注册表行在前：`skill-filesystem` 在它的 `apply` 里 `ctx.skills.registerProvider(...)`。
    // `without(SkillCatalogRow)`：本部署装了上游 `SessionController`（`provideApiSession()`），它自己在
    // init 里 `new SessionSkillCatalog(ctx)` 占住了 `sessionSkillCatalog`；适配行再装一遍就是同名重复注册。
    // 端点行按令牌优先、按名回退，所以两种拓扑都成立。
    ...provideSkill(without(SkillCatalogRow)),
  ];
}

/**
 * 存储：hub 与 domain 行在前，**后端行在后**（后端在自己的 `onInit` 里 `ctx.storage.backend.register`，
 * 要求 hub 已就位；domain 是惰性的，第一次 `open` 时才查后端，所以它可以先挂）。
 */
function storageProviders(_dataDir: string): ProviderEntry[] {
  return [
    // KV 域路由到 **rdb**（`@morlay/session-rdb` 注册的那个后端）：会话落盘与 KV 域同一个库，
    // 事务能跨着用，`<dataDir>/storages/*.json` 也不会再被创建。
    // **不装 json 后端**（`provideStorageJson`）：装了会多一个没人路由的 `storages/` 目录。
    ...provideStorage(configure(StorageDomainDefault, { backend: "rdb" })),
  ];
}

/**
 * 环境面：ptc / 附件 / 浏览器与桌面操作。
 *
 * `provideAgentUse()` 是两条 MCP 客户端行（`agent-browser mcp` / `agent-desktop mcp`）：它们只要
 * `tools` 服务，命令找不到时照常激活、只是不产出工具（上游默认 `failOnStartupError: false`）。
 */
function environmentProviders(): ProviderEntry[] {
  return [
    ...providePtc(),
    ...provideAttachment(),
    ...provideAgentUse(),
    // 交付物：工作区变更的数据源 + `/api/present.host` 那四条路由。
    // 路由行要 `connection`（zephyr-app）/ `sessionQuery` / `sessionController` / `workspaceFiles` /
    // `fs` / `sandboxPolicy` / `workspaceChanges`——前六件在本函数的同级或更早各组里，所以排在这里。
    ...provideDeliverables(),
  ];
}

/** 文件上传：要 agent 目录、附件、命令注册表、连接四份面，所以排在 agent 之后。 */
function uploadProviders(): ProviderEntry[] {
  return [...provideUpload()];
}

/**
 * 会话端点（上游 `SessionController` 那一族）：与 `provideSessionRemote()` 并列装，两者内部无相互
 * import（会成环）。它要 `fileUploads`、工作区分辨等面，所以排在装配的后段。
 */
function sessionEndpointProviders(): ProviderEntry[] {
  // 试验：三段合成一次调用（放在装配后段）。
  return [...provideConversationServer(without(SessionQuerySqlite))];
}

/** 认凭据：`Credentials` 的实现行（`connection` 行是它的消费方）。 */
function credentialsProviders(): ProviderEntry[] {
  return [...provideAuth()];
}

/**
 * 配置（上游 settings 的宿主半）。
 *
 * `llm-pi-ai` 的 **ollama route 默认配上**：没有它，「模型」目录是空的、输入区的模型座位选不了东西。
 * 配置分三层（行默认 → 装配 patch → 用户层），这里给的是第二层——用户在设置里改过之后以**用户层**
 * 为准（落盘在 `<dataDir>/settings.toml`，只存相对前两层的差异）。
 */
function settingsProviders(): ProviderEntry[] {
  return [
    // 设置机制先装：provider 行的 `onInit` 要往 `SettingSchema` 里注册自己的 schema。
    ...provideSetting(),
    // feature 叠在 `provideLlmProviders()` 的清单上（第二个参数是 feature 列表），与 `provideXxx(configure(...))`
    // 是同一套写法——装配面只给差异值，默认值仍由上游 schema 补。
    ...provideLlmProviders(
      configure(LlmPiAi, {
        providers: {
          ollama: {
            apiKeyEnv: "OLLAMA_API_KEY",
            displayName: "Ollama Cloud",
            api: "openai-completions",
            baseURL: "https://ollama.com/v1",
            reasoning: "high",
            requestImageMaxBytes: 2_097_152,
            models: [
              {
                id: "deepseek-v4.1-flash:1017",
                name: "Dpsk V4.1 Flash 1017 @ Ollama Cloud",
                contextWindow: 1_000_000,
                input: ["text", "image"],
                reasoningEfforts: {
                  off: null,
                  low: "low",
                  high: "high",
                  max: "max",
                },
              },
            ],
          },
          amr: {
            apiKeyEnv: "AMR_API_KEY",
            displayName: "Open Design",
            api: "openai-completions",
            baseURL: "https://amr-link.open-design.ai/v1",
            reasoning: "high",
            requestImageMaxBytes: 2_097_152,
            models: [
              {
                id: "deepseek-v4.1-flash",
                name: "Dpsk V4.1 Flash 1017 @ Open Design",
                contextWindow: 1_000_000,
                input: ["text", "image"],
                reasoningEfforts: {
                  off: null,
                  low: "low",
                  high: "high",
                  max: "max",
                },
              },
            ],
          },
        },
      }),
    ),
    // 两个**具体设置项**由框架层注册（机制也在那里）：主题的 durable schema 与「开发者工具」偏好。
    UiThemeSchema,
    UiSettingsPreferences,
  ];
}

/** agent 核心：目录 / 模型 / 工具注册表 / 循环 / 命令 / 子代理。 */
function agentProviders(): ProviderEntry[] {
  return [
    // 执行器只有一个：本部署选 PTC（`providePtc()` 那一行把执行器装成根作用域的部署默认），
    // 上游的 native 行与之在同一个 scope 上互斥（`setExecutor` 抛 "Only one tool executor may be
    // registered in each scope"），所以在这里剔掉。执行器选择的语义归 `@morlay/dsh-agent-loop`。
    ...provideAgent(),
    ...provideCommand(),
    // 执行器只有一个：本部署选 PTC，剔掉 native 那条。
    ...provideAgentLoop(without(ToolExecutorNative)),
    // Agent Teams：团队服务（`agentTeams`）+ 它那套工具（`team_task_*` / `send_message` / `list_agents` …）；
    // 派生队友用上游 `subagent` / `subagent_fork`（`spawn_teammate` 在 v0.2.1-rc.2 已移除）。
    // 它要 `subagents` 服务，所以排在 `provideSubagent()` 之后；上游普通 `subagent` / `subagent_fork`
    // **不禁**——两套并存由这个装配面决定（上游那套 profile 会禁掉它们换 Team，本部署不跟）。
    ...provideAgentTeam(),
  ];
}

/** 任务面：job（外加开发态换树要用的「job 忙不忙」判据）。 */
function taskProviders(): ProviderEntry[] {
  return [...provideJob(), ...provideJobIdleGuard()];
}

/** 工作区 / 目录选择（host 面）。 */
function workspaceProviders(): ProviderEntry[] {
  return [
    ...provideWorkspace(),
    // `remote.workspaceFiles` 的宿主面（上游 `WorkspaceFiles` + 五条端点）：要沙箱策略与会话/持久化，
    // 所以由装配面显式装上，不塞进 `provideSandbox()`。
    ...provideWorkspaceFiles(),
  ];
}

/** 工具面：环境工具 / 工具策略 / web 访问 / 遥测 / `llm/*` 的 wire 行。 */
function toolProviders(): ProviderEntry[] {
  return [
    // 工具行按能力域分装：`bash` 在 shell 域，文件 / 检索在 sandbox 域。
    ...provideFsTools(),
    // 模型面向的 ask_user_question：它读 userQuestions 队列（下面 deploymentProviders() 里的
    // providePermissionFor() 装）。带 scope 的行不在应用根装配，所以这一行与那份队列在清单里的
    // 先后不影响它拿到队列。
    ...provideAskUserTool(),
    ...provideWebAccess(),
    ...provideToolWeb(),
    // `llm/*` 的 wire 面：由 agent 域的 `provideLlmEndpoint()` 出。
    // 它的 remote 面**不在这里登记**：`descriptor` 写在契约上，由 framework 链里的
    // `provideRemoteGroups()` 统一读（那一行在此之前，见 `frameworkProviders()`）。
    ...provideLlmEndpoint(),
  ];
}

/**
 * 需要部署值的域 + 本应用自己的 Provider（路径与档位只在这一处给，包内只留默认值）。
 * @returns provider 清单。
 */
function deploymentProviders(paths: CustomProvidersOptions): ProviderEntry[] {
  const { dataDir, defaultWorkingDirectory, profileDir } = paths;
  return [
    // 子进程运行时（独立域）：`TerminalController` 与沙箱执行器的 `static inject` 都读它，
    // 所以排在 `provideShell()` / `provideSandbox()` **之前**（它们构造期就按名字取 `ctx.subprocess`）。
    ...provideSubprocess(),
    ...provideShell(),
    // 沙箱的根与「从哪开始」是同一件事的两个面：缺省都指向启动器给的起始目录。
    // **执行面换成本部署的可配置实现**：`provideConfigurableSandbox()` 的两个实现（`Sandbox` /
    // `FileSystem`）要顶掉官方那两行，否则 `<dataDir>/sandbox.toml` 里的 access 规则根本不会被读
    // （症状是 agent-browser 起不来、XDG 缓存写不进去）。策略行保留官方那份，只改它的部署值。
    ...provideSandbox(
      without(SandboxDefault),
      without(FsSandbox),
      configure(SandboxPolicyDefault, {
        mode: permissionMode,
        workspaceRoot: defaultWorkingDirectory,
      }),
    ),
    // 规则面：`SandboxFileDefault`（读写 `<dataDir>/sandbox.toml`，首次启动落默认 access）+
    // 两个替换实现 + 运行时文本。缺了它，沙箱只有"工作区可写"。
    ...provideConfigurableSandbox(),
    ...provideWorkingDirectory(
      configure(WorkingDirectoryDefault, {
        defaultDirectory: defaultWorkingDirectory,
      }),
    ),
    // 右栏的终端：上游 `TerminalController` 的 `static inject` 要 `sandboxPolicy` / `workingDirectory`，
    // 而适配行是**同步 `new`**（`super(ctx, name)` 当场做 inject 检查），所以必须排在它们之后。
    ...provideTerminal(),
    ...providePermissionFor(permissionMode),
    // 部署参数（`AppEnv`）：路径全部在这里显式给（不读环境变量、不向上找目录）。
    // 装配形态是「清单 + 调用方的 feature」：`provideAppEnv` 只声明条目，部署值由
    // `configure(实现类, patch)` 叠加——feature 不能写进清单本身。
    ...provideAppEnv(
      configure(AppEnvDefault, {
        // 三项都是启动器给的部署值：装配根（依赖解析的基准）、数据根、起始目录。
        profileDir,
        dataDir,
        defaultWorkingDirectory,
      }),
    ),
  ];
}
