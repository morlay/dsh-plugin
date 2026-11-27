// 用户消息行上的「我们的两个按钮」，坐进**上游那一行**里（`MessageIconActions` 的 `extraActions`）。
//
// 为什么能这么写：我们覆盖了 `conversation.chat.node` 的 `user` / `steering`（`priority: -1`），所以**我们**就是
// 传 `extraActions` 的那个人 —— 上游 `UserMessageNodeView` 自己不传，但 `MessageIconActions` 这个组件一直有这个口
// （「Slot-rendered actions owned by independent plugins」，落在 copy 与 branch 之间）。所以「覆盖 ≠ 重写」：
// 覆盖 view 之后，样式、markup、时钟与复制行为全部归上游组件，我们只加自己那两个按钮。
import {
  IconButton,
  IconEditOutlineRegular,
  IconRefreshOutlineRegular,
  Tooltip,
} from "@morlay/zephyr-ui";
import type { ChatViewSlotProps } from "@morlay/dsh-conversation/contract";
import { MessageIconActions } from "@deepseek-ai/dsh-client-ui-chat/src/client/chat/MessageIconActions.tsx";
// 按钮用我们自己的 `IconButton`：它的几何与色阶就照上游 `.action` 写在自己那份 CSS 里，所以这里**不读**
// 上游的 `.module.css`（那是内部面，上游挪位置就构建期断）。对齐的判据是两份 CSS 的声明逐条相等，
// 钉在 `__tests__/user-message.view.spec.dom.tsx`。
import type { ReactNode } from "react";

/** 动作行的入参：复制的文本、时钟时间、两个动作的（可选）文案与回调。 */
export interface UserMessageActionsProps {
  /** 复制按钮写进剪贴板的纯文本（上游组件用它）。 */
  readonly text: string;
  /** 消息时间（epoch ms）：时钟用；省略就不画时钟（本地回显那种没有时间的情况）。 */
  readonly time?: number | undefined;
  /** 「编辑」的无障碍名与回调；两者都给才出现这个按钮。 */
  readonly editLabel?: string | undefined;
  readonly onEdit?: (() => void) | undefined;
  /** 「重试」的无障碍名与回调；两者都给才出现这个按钮。 */
  readonly retryLabel?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  /** 上游 chat 字典座位（复制 / 日期模板的文案）。 */
  readonly t: ChatViewSlotProps["t"];
}

/**
 * 一条用户消息的动作行：上游 `MessageIconActions`（时钟 / 复制 / 行容器归它）+ 我们的「编辑 / 重试」
 * 两个 `IconButton`。
 * @param props - 复制的文本、时间、两个动作与文案座位。
 * @returns 动作行元素（按钮数恒为 1～3：复制 + 编辑 + 重试）。
 */
export function UserMessageActions({
  text,
  time,
  editLabel,
  onEdit,
  retryLabel,
  onRetry,
  t,
}: UserMessageActionsProps): ReactNode {
  const extraActions = (
    <>
      {editLabel === undefined || onEdit === undefined ? null : (
        <Tooltip label={editLabel} side="bottom">
          <IconButton label={editLabel} onClick={onEdit}>
            <IconEditOutlineRegular />
          </IconButton>
        </Tooltip>
      )}
      {retryLabel === undefined || onRetry === undefined ? null : (
        <Tooltip label={retryLabel} side="bottom">
          <IconButton label={retryLabel} onClick={onRetry}>
            <IconRefreshOutlineRegular />
          </IconButton>
        </Tooltip>
      )}
    </>
  );
  return (
    <MessageIconActions
      text={text}
      clock="start"
      {...(time === undefined ? {} : { time })}
      t={t}
      extraActions={extraActions}
    />
  );
}
