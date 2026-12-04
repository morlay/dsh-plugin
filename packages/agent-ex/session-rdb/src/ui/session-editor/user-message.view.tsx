// user / steering 两条消息行：替掉官方内置渲染（keyed 位置同 key + 更低 priority 即替换）。
//
// 动作行只有编辑（撤回回填）与重试：都是针对**这条消息**的编辑动作。分叉不在这一行——它的语义是
// "以某个边界把会话复制一份"，属于**回合末尾**（turn-end）那处的动作，由上游 `TurnTailNodeView` 的
// `onBranch` 提供；在这里再挂一个是重复入口（用户报的就是这个）。
import { Button, Modal, Row, Stack } from "@morlay/zephyr-ui";
import type {
  ChatNodeOwnerProps,
  ChatNodeViewProps,
  UserContentAttachment,
  UserContentData,
  UserMessageNode,
} from "@morlay/dsh-conversation/contract";
import type { UserTextFacts } from "@morlay/dsh-conversation/contract";
import type { InjectFace, PropsRenderFactories } from "@morlay/zephyr-ui";
import { memo, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Feedback } from "../shared/feedback.tsx";
import { UserMessageActions } from "./user-message-actions.tsx";
import type { SessionEditorFace } from "./session-editor.face.ts";

// 内容拆成工厂要的三份：文本、按原顺序的附件、其余块。呈现（含图片槽）归工厂。
// 入参就是上游声明的内容块联合（`UserMessageNode["content"]`）：判别式在类型里，按 `type` 收窄即可。
function contentParts(content: UserMessageNode["content"]): {
  text: string;
  texts: string[];
  attachments: UserContentAttachment[];
  rest: unknown[];
} {
  const texts: string[] = [];
  const attachments: UserContentAttachment[] = [];
  const rest: unknown[] = [];
  for (const block of content) {
    if (block.type === "text") texts.push(block.text);
    else if (block.type === "image") {
      attachments.push({ type: "image", image: { attachment: block.attachment } });
    } else rest.push(block);
  }
  // 多块消息按空行拼回 raw markdown；撤回回填用的是 texts（全部块）。
  return { text: texts.join("\n\n"), texts, attachments, rest };
}

function UserStyleBubble({
  content,
  referenceLabels,
  skillNames,
  loadImage,
  renderFactorySlot,
  actions,
}: {
  content: UserMessageNode["content"];
  referenceLabels?: readonly string[] | undefined;
  skillNames?: readonly string[] | undefined;
  loadImage: ChatNodeOwnerProps["loadImage"];
  renderFactorySlot: PropsRenderFactories["renderFactorySlot"];
  actions?: ((text: string) => ReactNode) | undefined;
}): ReactNode {
  const parts = useMemo(() => contentParts(content), [content]);
  const prepared = useMemo<UserContentData>(
    () => ({
      text: parts.text,
      attachments: parts.attachments,
      extraBlocks: parts.rest,
      ...(referenceLabels === undefined ? {} : { referenceLabels }),
    }),
    [parts, referenceLabels],
  );
  const facts = useMemo<Readonly<Partial<UserTextFacts>>>(
    () => ({
      ...(referenceLabels === undefined ? {} : { sessionLabels: referenceLabels }),
      ...(skillNames === undefined ? {} : { skillNames }),
    }),
    [referenceLabels, skillNames],
  );
  return (
    <Stack align="end" gap={6} data-time-hover-root="">
      {/* 内容整块交回上游工厂 `conversation.chat.user.content`：附件（含图片槽）、文本与引用呈现都归它，
          那个槽的声明权在工厂手里，自己渲染会被拒。这里只保留自己的动作行。 */}
      {renderFactorySlot("conversation.chat.user.content", {
        content: prepared,
        loadImage,
        facts,
        interactive: true,
      })}
      {actions === undefined ? null : actions(prepared.text)}
    </Stack>
  );
}

/**
 * 这一行渲染面的 props：**它真正读的那几格**（其余框架席位由渲染器注入，这里用不到）。
 *
 * 声明成派生面的子集而不是整个 `ChatNodeViewProps`：注册处传的是完整派生面（超集），把它交给
 * 「只要这几格」的组件是安全的（参数逆变）；反过来要求整份面，会让每一处渲染都得多凑二十几个用不到的
 * 席位——那是形状没说清，不是调用方偷懒。
 */
type Props = Pick<ChatNodeViewProps<"user" | "steering">, "node" | "t" | "loadImage" | "renderFactorySlot"> &
  // 注入面同样只取用到的那三个动作（`fork` 不在这一行：分叉的入口在回合末尾，见文件头）。
  InjectFace<Pick<SessionEditorFace, "recall" | "retry" | "editorT">>;

export const UserMessageNodeView = memo(function UserMessageNodeView({
  node,
  t,
  loadImage,
  renderFactorySlot,
  recall,
  retry,
  editorT,
}: Props): ReactNode {
  const data = node.data;
  // 撤回的草稿：该消息的全部文本块（只回填首块会丢内容）。它同时也是重放进去的那份内容。
  const recallTexts = contentParts(data.content).texts;
  const [confirmingRecall, setConfirmingRecall] = useState(false);
  const [confirmingRetry, setConfirmingRetry] = useState(false);
  // 动作失败要落在消息行上：只写 logger 的话，用户看到的与「点了没反应」完全一样。
  const [actionFailed, setActionFailed] = useState(false);
  // 在途：确认按钮不可重复触发（两个动作都会派生新会话，都不能发两次）。
  const [acting, setActing] = useState(false);

  const turnLocation =
    node.location.kind === "turn" || node.location.kind === "step" ? node.location.turn : undefined;
  const turn = turnLocation?.turn;
  // 该轮的起点（`turn/start` 的 seq）：三个动作的锚点都由它一行减法得出，不再读 events。
  const turnStartSeq = turnLocation?.start?.seq;
  // 重试只对已闭合轮次开放（未闭合 / 无闭合边界的轮次无法派生）。
  const retryable = turnLocation?.status === "closed";
  // 撤回要回填草稿：没有文本块就没有可回填的东西。
  const editable = recallTexts.length > 0;
  // 编辑（撤回）与重试共用一个门槛：该轮有 `turn/start` 才有可派生的锚点。
  // 轮外的消息两样都没有：没有 `turn/start` 的轮不该有动作行。
  const onEdit =
    editable && turnStartSeq !== undefined
      ? (): void => {
          setConfirmingRecall(true);
        }
      : undefined;
  // 重试先弹确认（会抛弃该回合及其后的内容）。
  const onRetry =
    retryable && turn !== undefined && turnStartSeq !== undefined
      ? (): void => {
          setConfirmingRetry(true);
        }
      : undefined;
  // 动作行：气泡只给一个「按文本渲染」的口子，所以这里给出的是**渲染函数**而不是 JSX——
  // 内联一个返回 JSX 的箭头会被当成「渲染期定义组件」（每次都换身份、子树被重挂）。
  const actionsOf = (text: string): ReactNode => (
    <UserMessageActions
      text={text}
      time={data.time}
      editLabel={editorT("edit")}
      {...(onEdit === undefined ? {} : { onEdit })}
      retryLabel={editorT("retry")}
      {...(onRetry === undefined ? {} : { onRetry })}
      t={t}
    />
  );
  return (
    <>
      {!confirmingRecall || turnStartSeq === undefined ? null : (
        <Modal
          open
          onClose={() => {
            if (acting) return;
            setConfirmingRecall(false);
          }}
          title={editorT("edit.title")}
          closeLabel={editorT("cancel")}
          description={editorT("edit.description")}
          footer={
            <Row gap={8} justify="end">
              <Button
                variant="outline"
                disabled={acting}
                onClick={() => {
                  setConfirmingRecall(false);
                }}
              >
                {editorT("cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={acting}
                aria-busy={acting}
                onClick={() => {
                  setActionFailed(false);
                  setActing(true);
                  void (async () => {
                    try {
                      if (!(await recall(recallTexts, turnStartSeq))) setActionFailed(true);
                    } finally {
                      setActing(false);
                      setConfirmingRecall(false);
                    }
                  })();
                }}
              >
                {editorT("edit.confirm")}
              </Button>
            </Row>
          }
        />
      )}
      {!confirmingRetry || turn === undefined || turnStartSeq === undefined ? null : (
        <Modal
          open
          onClose={() => {
            if (acting) return;
            setConfirmingRetry(false);
          }}
          title={editorT("retry.title")}
          closeLabel={editorT("cancel")}
          description={editorT("retry.description", { turn })}
          footer={
            <Row gap={8} justify="end">
              <Button
                variant="outline"
                disabled={acting}
                onClick={() => {
                  setConfirmingRetry(false);
                }}
              >
                {editorT("cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={acting}
                aria-busy={acting}
                onClick={() => {
                  setActionFailed(false);
                  setActing(true);
                  void (async () => {
                    try {
                      if (!(await retry(turnStartSeq, data.content))) setActionFailed(true);
                    } finally {
                      setActing(false);
                      setConfirmingRetry(false);
                    }
                  })();
                }}
              >
                {editorT("retry.confirm")}
              </Button>
            </Row>
          }
        />
      )}
      {actionFailed ? (
        <Feedback tone="failure" source="action" text={editorT("action.failed")} />
      ) : null}
      <UserStyleBubble
        content={data.content}
        {...(data.referenceLabels === undefined ? {} : { referenceLabels: data.referenceLabels })}
        {...(data.skillNames === undefined ? {} : { skillNames: data.skillNames })}
        loadImage={loadImage}
        renderFactorySlot={renderFactorySlot}
        actions={actionsOf}
      />
    </>
  );
});
