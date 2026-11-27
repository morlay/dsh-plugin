// 会话编辑的动作面：消息渲染行经 slot 的 inject 面拿到这几个动作与它们的文案。
//
// 它是**浏览器半的契约**（进程内、非 wire）：页面只见动作，wire 细节在 `session-editor.store.ts`。
//
// 三个动作的锚点全由**插槽给的 seq** 直接得出（`node.location.turn.start.seq`），不再需要消息坐标：
// 派生 + 重放 + 归档都在 store 里调上游（`session/create` / `fork` / `prompt` / `workspace/archiveSession`）。
import type { SessionEditorTranslate } from "./locales.ts";
import type { MessageContentBlock } from "./session-editor.derive.ts";

// 属性式函数类型而非方法签名：这几个动作要被渲染面解构后直接调用，没有 `this` 可言。
export interface SessionEditorFace {
  /**
   * 重试该轮：从该轮的 `turn/start` **之前**派生一条子会话，再把这条用户输入重放进去。
   * @param turnStartSeq - 该轮 `turn/start` 的 seq（`node.location.turn.start.seq`）。
   * @param replay - 这条用户消息的内容（`node.data.content`）。
   * @returns 是否已生效。
   */
  retry: (turnStartSeq: number, replay: readonly MessageContentBlock[]) => Promise<boolean>;
  /**
   * 撤回该轮：同形，重放的是草稿（`texts` 同时也回填到输入框）。
   * @param texts - 这条消息的全部文本块（按原顺序）。
   * @param turnStartSeq - 该轮 `turn/start` 的 seq。
   * @returns 是否已生效。
   */
  recall: (texts: readonly string[], turnStartSeq: number) => Promise<boolean>;
  /** 从某条消息分叉：复制它之前的对话成新会话，原会话不动。 */
  fork: (atSeq: number) => Promise<boolean>;
  /** 动作行的文案：字典归本包（`locales.ts`），渲染面不写中文。 */
  editorT: SessionEditorTranslate;
}
