import { type ProviderList } from "@morlay/zephyr";
import { LlmEndpointClient, SubagentsEndpointClient } from "@morlay/dsh-agent/ui";
import { AgentScopesDefault } from "./agent-scopes.service.ts";
import { provideSessionShellSlots } from "./shell/index.ts";
import { provideSidechatUi } from "./sidechat.provide.ts";
import { provideSessionInputSlots, provideSessionSlots } from "./session-ui.provide.ts";

/**
 * 对话域的**浏览器半**：一份清单装完本包的界面面。
 *
 * 内部顺序即依赖顺序：
 * 1. `provideSessionShell()`：`SessionLayout` 包装上游 `ui-session`，产出 `uiSession`；
 * 2. `provideSessionShellSlots()`：侧栏骨架，**要 `uiWorkspace`**（由 workspace 域的 `provideWorkspaceUi()` 给，
 *    所以调用方必须把它排在本函数之前）与 `Layout`；
 * 3. `provideSessionSlots()`：主视图 / 内容渲染 / 会话内卡片（产出 `conversation`）；
 * 4. `provideSessionInputSlots()`：输入区触发器、命令 UI 行、`@` 引用——**要 `remote.commands`**，
 *    所以调用方必须把 `provideCommandUi()` 排在本函数之前。
 * 5. `provideSidechatUi()`：`/side` 命令与右栏旁支会话页签——它往 `commandUi` 与
 *    `sidebarRightTabs` 两张**别人建的注册表**里注册，所以排在上面两条之后。
 *
 * @returns provider 清单。
 */
export function provideConversationUi(): ProviderList {
  return [
    // 转发请求（审批、用户提问）到浏览器只剩 `agentId`：这张表把它解析回会话作用域，
    // 否则 listener 认不出会话、直接 `next()`——界面上是一张卡都不弹。
    AgentScopesDefault,
    // `remote.subagents` 的那份 descriptor 由 agent 域的客户端形态自己挂（它的 `onInit`）：
    // 会话界面的子代理入口全读那一面，所以它要排在下面那些界面行之前。
    SubagentsEndpointClient,
    // `remote.llm` 同理（设置页的模型目录读那一面）：那份上游 remote 令牌的依赖只在 agent 域的
    // 客户端形态里，设置页不再自己去 `$mount`。
    LlmEndpointClient,
    ...provideSessionShellSlots(),
    ...provideSessionSlots(),
    ...provideSessionInputSlots(),
    ...provideSidechatUi(),
  ];
}
