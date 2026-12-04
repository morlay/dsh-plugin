/**
 * 视图的闭环：注册到 `conversation.input.overlay`，并按 store 状态渲染。
 *
 * 装配本包的浏览器半（真目录走 wire）+ 假执行器 + 一个最小的 `Slots`/渲染宿主；不碰别的域。
 */
import { CommandId } from "@deepseek-ai/dsh-commands/src/brand.ts";
import { bootstrapApplication, Injectable, configure, without } from "@morlay/zephyr";
import {
  ClientConnectionDefault,
  provideClientConnection,
  provideClientRemote,
  provideRenderer,
  Slots,
} from "@morlay/zephyr-app/client";
import { MockHost, MockHostTransport } from "@morlay/zephyr-app/testing";
import { act, type ReactNode } from "react";
import type { PropsRenderSlots } from "@deepseek-ai/dsh-client-ui-slots/client";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { CommandRunner } from "@morlay/dsh-command/contract";
import type { CommandExecuteValue } from "@morlay/dsh-command/endpoint";
import type { CommandEntry } from "@morlay/dsh-command/contract";
import { CommandPaletteStore } from "@morlay/dsh-command/ui";
import { CommandPaletteView } from "@morlay/dsh-command/ui";
import { RemoteCommandRunner, provideCommandUi } from "@morlay/dsh-command/ui";

// **两条**（不是三条）：判据是「渲染出来的是目录给的那些」，多一条就分不清是不是硬编码。
const ENTRIES: readonly CommandEntry[] = [
  { name: "model", description: "切换模型" },
  { name: "compact", description: "压缩上下文" },
];

@Injectable()
class FakeRunner extends CommandRunner {
  async run(): Promise<CommandExecuteValue> {
    return { commandId: CommandId(""), result: { kind: "success" } };
  }
}

/**
 * 根位置的占据者：只声明并渲染 `conversation.input.overlay`（本 spec 的判据是「视图注册上去了」）。
 * @param props - 根位置的 props（子位置的 `renderSlot` 由渲染器给）。
 * @returns 子位置节点。
 */
function RootShell(props: PropsRenderSlots<"conversation.input.overlay">): ReactNode {
  // list 位置的 owner props 是空的（`OwnerOf` 没声明）；渲染器按它决定条目形态。
  return props.renderSlot("conversation.input.overlay", {});
}

describe("命令弹层视图", () => {
  test("注册到 conversation.input.overlay，并按打开状态渲染条目", async () => {
    const host = new MockHost({ "commands/list": () => ENTRIES.map((entry) => ({ ...entry })) });
    const app = await bootstrapApplication({
      // `Slots` 是视图注册的宿主面：装框架的渲染器模块（它是模块，不是 provider）。
      providers: [
        ...provideRenderer(),
        // 真 `Remote`（只换传输）+ 真目录（`RemoteCommandCatalog` → `remote.commands.list`）。
        ...provideClientConnection(
          configure(ClientConnectionDefault, { origin: "http://127.0.0.1:1" }),
        ),
        ...provideClientRemote(),
        { provide: MockHost, useValue: host },
        MockHostTransport,
        ...provideCommandUi(without(RemoteCommandRunner)),
        FakeRunner,
        CommandPaletteView,
      ],
    });
    const slots = app.get(Slots);
    try {
      // 位置由父条目的 `children` 声明（生产里是 `ui-conversation`）；这里用一个最小的 root 条目声明它。
      slots.register(
        {
          name: "root",
          children: { "conversation.input.overlay": { kind: "list", scope: "session" } },
        },
        RootShell,
      );
      // `@SlotView` 的注册走 `slots.inject(name, …)`（等位置声明），给它一个微任务。
      await Promise.resolve();
      expect(
        slots.entries("conversation.input.overlay").length,
        "视图应注册到 conversation.input.overlay",
      ).toBe(1);

      const store = app.get(CommandPaletteStore);
      await act(async () => {
        await store.open("s1");
      });
      expect(store.stateOf("s1").open).toBe(true);
      expect(store.visibleOf(store.stateOf("s1")).map((entry) => entry.name)).toEqual([
        "model",
        "compact",
      ]);
    } finally {
      await app.dispose();
    }
  });
});
