// **上游装配差集的具名例外表**：哪些上游 bundle / 行我们**有意**不装，以及为什么。
//
// 为什么这里不设「数字基线」：基线的意思是「一直有 N 条，别管」，于是新漏的那一条就被老的 N 条掩护掉。
// 这里每一条都点名一个上游 bundle（或一个能力），旁边写清为什么不装——新增一条要有人写理由，理由站不住
// 就会被评审打回；而**没写进表的**上游行，一律进报告的「遗漏候选」。
//
// home 为什么在 devkit 而不是 `apps/zephyr-custom/.agents/`：与 `rules.ts` 的 `UPSTREAM_UTIL_PACKAGES` /
// `UPSTREAM_SHARED_FACES` 同一个口径——**判据与它的豁免住在同一处**，报告只按这里的表走；别处再写一份
// 白名单就是第二个 truth。装配层要做的是「新装 / 撤装一个上游 bundle」时改这张表，理由写在条目上。

/** 一条例外。 */
export interface AssemblyException {
  /** 上游 bundle 的身份（`experimental/im-bundle`），或行级例外的能力名（`dsh-hmr`）。 */
  readonly target: string;
  /** 为什么不装：写**事实**（本部署有什么、缺什么），不写「以后再说」。 */
  readonly reason: string;
}

/**
 * 整包不装的上游 bundle。
 *
 * 三类：① 别的 profile（本部署只跟 web 的两层：`base` + `web-app`）；② 第三方连接器（要账号与托管
 * MCP，装不装是部署方的产品决定）；③ `experimental/` 的评估能力（上游自己也不承诺）。
 */
export const EXCEPTED_BUNDLES: readonly AssemblyException[] = [
  {
    target: "bundle/headless",
    reason:
      "别的 profile：`dsh headless` 一次性跑、没有服务端；本部署是 web 形态（`apps/zephyr-custom` 装 web 面）",
  },
  {
    target: "bundle/sdk-app",
    reason:
      "别的 profile：`dsh sdk` 起 JSON-RPC 服务端给外部 SDK 用；本部署自己就是应用，不当别人的服务端",
  },
  {
    target: "bundle/sdk-minimal",
    reason:
      "别的 profile：`dsh sdk-minimal` 自带完整 SDK 树、不叠 base（上游自己说明它是例外形态）",
  },
  {
    target: "bundle/acp-app",
    reason: "别的 profile：`dsh acp` 只有自动化 ACP 面；本部署没有 ACP 客户端要接",
  },
  {
    target: "connector/dingtalk",
    reason: "第三方连接器（钉钉）：要官方 `dws` CLI 与账号，本部署不接钉钉",
  },
  {
    target: "connector/feishu",
    reason: "第三方连接器（飞书）：要官方 `lark-cli` 与账号，本部署不接飞书",
  },
  {
    target: "connector/linear",
    reason: "第三方连接器（Linear）：走 Linear 托管的 MCP server，本部署没有它的账号与授权面",
  },
  {
    target: "connector/notion",
    reason: "第三方连接器（Notion）：走 Notion 托管的 MCP server，同上",
  },
  {
    target: "connector/tencent-docs",
    reason: "第三方连接器（腾讯文档）：走腾讯托管的 MCP server，同上",
  },
  {
    target: "connector/tencent-meeting",
    reason: "第三方连接器（腾讯会议）：要官方 `tmeet` 与账号，本部署不接会议",
  },
  {
    target: "connector/wecom",
    reason: "第三方连接器（企业微信）：要官方 `wecom-cli` 与授权，本部署不接企微",
  },
  {
    target: "subagent/subagent-claude-code",
    reason:
      "外部子代理 provider：本部署的子代理走上游 `subagent` / `subagent_fork` 的 in-process 实现，不起外部进程",
  },
  {
    target: "experimental/auto-review",
    reason:
      "按工具跑的 LLM 授权复核（Auto 权限预设的附件）：本部署只有三档 `permission-presets` + 沙箱策略",
  },
  {
    target: "experimental/badge-skill-bundle",
    reason: "让 agent 往产物里加 powered-by 徽标的技能：本部署不装营销类技能",
  },
  {
    target: "experimental/client-ui-connectors",
    reason: "Plugins 页里管连接器与自定义 MCP 的 UI：连接器一个都不装（见上 7 条），没有读者",
  },
  {
    target: "experimental/client-ui-sidechat",
    reason: "从当前点分叉出侧聊：本部署没有侧聊面（会话分支不在本部署的产品面里）",
  },
  {
    target: "experimental/cot-translation-bundle",
    reason: "展开推理的机器翻译：本部署不翻译推理内容",
  },
  {
    target: "experimental/cua-bundle",
    reason:
      "macOS / Windows 的 Computer Use：本部署的操作面是 `provideAgentUse()` 的两条 MCP 行，不装原生 CUA",
  },
  {
    target: "experimental/cua-mcp",
    reason:
      "把 Computer Use 当 MCP stdio server 暴露给外部 harness：本部署是应用，不当别人的 MCP 服务端",
  },
  {
    target: "experimental/deepseek-chat-import",
    reason: "导入 DeepSeek 聊天导出：一次性迁移工具，不进运行期装配",
  },
  {
    target: "experimental/forge-bundle",
    reason: "变更请求面板与 worktree 开关：本部署的变更面是自己的 `provideDeliverables()`",
  },
  {
    target: "experimental/im-bundle",
    reason: "把飞书 / Lark 群接到同一会话：本部署不接 IM 网关（连接器同理，见上）",
  },
  {
    target: "experimental/inspector",
    reason:
      "跨 realm 的 CDP 调试 hub：本部署的诊断面是 `provideLoggerExporter()` 的 telemetry 出口",
  },
  {
    target: "experimental/inspector-profile",
    reason: "原始会话日志与 Chat 节点检查的 Web bundle：同上，同属诊断面",
  },
  {
    target: "experimental/liveshare",
    reason: "LiveShare 宿主：会话分享要单独的 Relay 服务，本部署没有这个服务",
  },
  {
    target: "experimental/office-frame-forwarding-bundle",
    reason: "原生只读 Office 预览（只在 Desktop 渲染）：本部署是浏览器形态，没有原生 frame",
  },
  {
    target: "experimental/plugin-market-bundle",
    reason:
      "插件市场（Discover 页从插件索引装 bundle）：本部署的插件来源是仓库内的 `packages/dsh-bundle/*`",
  },
  {
    target: "experimental/ralph-bundle",
    reason: "「显式要求重复的活儿」每次换新 agent 重跑：本部署的重复执行面在 agent-loop / jobs",
  },
  {
    target: "experimental/read-aloud-bundle",
    reason: "朗读回复（DeepSeek 云语音合成）：本部署没有语音合成的装配面",
  },
  {
    target: "experimental/session-search",
    reason:
      "让 agent 检索本工作区更早的会话：查询由 RDB 接管（装配里 `without(SessionQuerySqlite)`），不装 sqlite 版",
  },
  {
    target: "experimental/session-titles-bundle",
    reason:
      "按新的人类提示刷新会话标题：本部署已装 `provideSessionTitle()` + `provideSessionTitleLlm()`",
  },
  {
    target: "experimental/terminal-bundle",
    reason:
      "可选的长驻终端（sidebar 里能看的那种）：本部署已装 `provideTerminal()`（上游 `TerminalController` 那一族）",
  },
  {
    target: "experimental/timeline",
    reason: "用任务树 / 进度条替换 Todo：本部署 Todo 与进度面都没装，换进度面是产品决定",
  },
  {
    target: "experimental/tool-worktree",
    reason:
      "建并进入 Git worktree 的模型工具：本部署的工作区面只有 `provideWorkspace()` 与 `provideWorkspaceFiles()`",
  },
  {
    target: "experimental/voice-input-bundle",
    reason: "语音输入（DeepSeek 云识别，可选本地 SenseVoice）：本部署没有录音与识别面",
  },
];

/**
 * 行级例外：整包照装、但某一行不装（或整包不装之外的那个别行）。
 *
 * 只放**能力级**判断（bundle 级例外走上面那张表）：一行不装要有自己的理由，别借整包的理由。
 */
export const EXCEPTED_ROWS: readonly AssemblyException[] = [
  {
    target: "dsh-hmr",
    reason:
      "配置重载行：本仓的开发态重载在 `@morlay/zephyr-dev`（`internal/server-hmr.ts` + `client-modules`），不起上游 profile 的 `cordis.yml` 重载",
  },
];

/**
 * 例外表里有没有这个 bundle。
 * @param bundle - bundle 身份（`experimental/im-bundle`）。
 * @returns 是否整包不装。
 */
export function isExceptedBundle(bundle: string): boolean {
  return EXCEPTED_BUNDLES.some((exception) => exception.target === bundle);
}

/**
 * 例外表里有没有这个能力。
 * @param capability - 能力名（{@link capabilityOf}）。
 * @returns 是否行级豁免。
 */
export function isExceptedRow(capability: string): boolean {
  return EXCEPTED_ROWS.some((exception) => exception.target === capability);
}

/**
 * 例外表的集合形态（差集要按集合查）。
 * @returns bundle 身份集合与能力集合。
 */
export function exceptionSets(): {
  readonly bundles: ReadonlySet<string>;
  readonly rows: ReadonlySet<string>;
} {
  return {
    bundles: new Set(EXCEPTED_BUNDLES.map((exception) => exception.target)),
    rows: new Set(EXCEPTED_ROWS.map((exception) => exception.target)),
  };
}
