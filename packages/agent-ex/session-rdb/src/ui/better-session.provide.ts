import { provide } from "@morlay/zephyr";
import { ConversationManagerController } from "./conversation-manager/conversation-manager.controller.ts";
import { ConversationManagerLocales } from "./conversation-manager/conversation-manager-locales.contribution.ts";
import { SessionAdminEndpointClient } from "./conversation-manager/session-admin.endpoint.client.ts";
import {
  ConversationManagerPageView,
  ConversationManagerPanellistContribution,
} from "./conversation-manager/conversation-manager.view.tsx";
import { ChatNodeActionsContribution } from "./session-editor/chat-node-actions.contribution.ts";
import { SessionEditorLocales } from "./session-editor/locales.ts";
import { SessionEditorStore } from "./session-editor/session-editor.store.ts";

// better-session 的浏览器半：两个消息动作（撤回回填 / 重试）与对话管理页；分叉的入口在回合末尾（上游）。
//
// 清单只收 Provider 类：位置类（`@SlotProvider` 的抽象类）只承载类型身份，由视图 `extends` 它定位，
// 本身不实例化。顺序 = 依赖：字典与管理页的端点客户端先，再是 store / 贡献 / 视图。
export const provideBetterSessionUi = provide([
  ConversationManagerLocales,
  SessionEditorLocales,
  SessionAdminEndpointClient,
  SessionEditorStore,
  ChatNodeActionsContribution,
  ConversationManagerController,
  ConversationManagerPageView,
  ConversationManagerPanellistContribution,
]);
