/**
 * 选中消息文本 →「引用文本」浮层（上游 `message-quotes` 的浏览器半）装上了没有。
 *
 * 判据是它往两个槽位注册的那两条：
 * - `conversation.chat.text-interaction` / `key: 'quote'`——选中模型回答文本时那个浮层（用户报的就是它）；
 * - `conversation.user.text.node` / `key: 'quote'`——用户消息里已引用的片段。
 *
 * 两处位置分别由 `ui-chat` 与 `ui-conversation` 声明；本 spec 只装这一行，所以按同一形状声明一次。
 * 「不装这一行 → 两个槽位都空」是这条 spec 的反向判据（见 `withRow: false`）。
 */
import { bootstrapApplication, configure } from "@morlay/zephyr";
import {
  ClientConnectionDefault,
  ConfigFormsInMemory,
  Slots,
  provideClientChain,
  provideTheme,
} from "@morlay/zephyr-app/client";
import { SessionController } from "@morlay/dsh-conversation/contract";
import { describe, expect, test } from "@morlay/dsh-conversation/testing";
import { onTestFinished } from "vitest";
import { UiConversation } from "../conversation/conversation.token.ts";
import { MessageQuotesSlot } from "../conversation/message-quotes-slot.ts";
import { MockHost, MockHostTransport } from "@morlay/zephyr-app/testing";
import type { PropsRenderSlots } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { ReactNode } from "react";

/** 等条件成立（槽位注册要等位置声明）。 */
async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  for (let waited = 0; !check() && waited < timeoutMs; waited += 10) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * 起装配，并声明这一行要注册的两个槽位。
 * @param withRow - 是否装 `MessageQuotesSlot`（`false` 是反向判据：两个槽位都该空）。
 * @returns `Slots`。
 */
async function boot(withRow: boolean): Promise<Slots> {
  const app = await bootstrapApplication({
    providers: [
      // 真 client 链（`Slots` / `Locale` / `Remote` 都是真实现）：本 spec 只换传输
      // （装配期可能有人 `$on`，换掉才不会有 socket 噪音）。
      ...provideClientChain(configure(ClientConnectionDefault, { origin: "http://127.0.0.1:1" })),
      // `ui-theme` 在 apply 期同步读 `configForms`：顺序由装配面写出来。
      ConfigFormsInMemory,
      ...provideTheme(),
      { provide: MockHost, useValue: new MockHost({}) },
      MockHostTransport,
      { provide: SessionController, useFactory: () => ({}) },
      {
        provide: UiConversation,
        useFactory: () => ({
          userText: { register: () => () => {} },
          interactions: { register: () => () => {} },
        }),
      },
      ...(withRow ? [MessageQuotesSlot] : []),
    ],
    timeoutMs: 10_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  const slots = app.get(Slots);
  // 两处位置的形状照抄声明方（`ui-chat` 的 chat 视图 children / `ui-conversation` 的 user.text.node）。
  slots.register(
    {
      name: "root",
      children: {
        "conversation.chat.text-interaction": { kind: "keyed", scope: "session" },
        "conversation.user.text.node": { kind: "keyed", scope: "session", inline: true },
      },
    },
    probeRoot,
  );
  return slots;
}

/**
 * 探针组件：占住 `root` 并声明两处键位（本 spec 只判「注册项落在哪」，不渲染）。
 * `register` 的 `RendersCheck` 要的是「组件真的消费了它声明的子位置」，所以照座位形状读一次。
 * @param props - 声明了那两个键位的 owner 面。
 * @returns 子位置（本 spec 不渲染）。
 */
function probeRoot(
  props: PropsRenderSlots<"conversation.chat.text-interaction" | "conversation.user.text.node">,
): ReactNode {
  // owner 面照上游 `TextInteractionSurface` 给（本 spec 不渲染，只为满足 `renderSlot` 的签名）。
  return props.renderSlot("conversation.chat.text-interaction", {
    trigger: "selection",
    dismiss: () => {},
    readText: () => null,
    clearSelection: () => {},
  });
}

/**
 * 槽位里注册项的键（keyed 槽位按 `key` 落，见 `slots.register` 的 options）。
 * @param slots - 真 `Slots`。
 * @param name - 位置 key。
 * @returns 每个注册项的 `key`。
 */
function keysOf(slots: Slots, name: string): (string | undefined)[] {
  return slots.entries(name).map((entry) => entry.options.key);
}

describe("选中引用的「引用文本」浮层", () => {
  test("装上之后两个槽位都有 quote 注册项", async () => {
    const slots = await boot(true);
    await until(() => keysOf(slots, "conversation.chat.text-interaction").length > 0);
    expect(
      keysOf(slots, "conversation.chat.text-interaction"),
      "选中模型回答文本时那个浮层就是这条注册项（没有 = 用户报的「没有」）",
    ).toEqual(["quote"]);
    await until(() => keysOf(slots, "conversation.user.text.node").length > 0);
    expect(keysOf(slots, "conversation.user.text.node"), "已引用的用户文本靠这条渲染").toEqual([
      "quote",
    ]);
  });

  test("不装这一行时两个槽位都是空的（反向判据）", async () => {
    const slots = await boot(false);
    expect(keysOf(slots, "conversation.chat.text-interaction")).toEqual([]);
    expect(keysOf(slots, "conversation.user.text.node")).toEqual([]);
  });
});
