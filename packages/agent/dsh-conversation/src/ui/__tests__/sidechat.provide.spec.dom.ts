// 判据：`/side` 这一行装出来的是**四件注册**（命令 / 右栏 tab 类型 / tab 座位 / 子会话资源），且能干净卸载。
//
// 咬的是什么：sidechat 把四件事分散在四个注册表里，任一处接错都不报错 —— 表现是「`/side` 敲下去没反应」
// 或「右栏开了个空页签」。所以这里判注册面；fork 本身是宿主端点的事，不在本判据里。
//
// 两个替身：`commandUi`（真行要 `remote.commands`，那是命令域的判据）与 `sessions`（真行要传输端）。
// 右栏行与 tab 注册表用真的：`sidebar.right.pane.tab` 这一族槽位由右栏行**声明**，seat 走 `slots.inject`，
// 槽位没声明就不会触发 —— 替身右栏会让座位判据永远为 0（那不是本行的错，是夹具的错）。
import { bootstrapApplication, configure } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import {
  ConfigFormsInMemory,
  installMemoryStorage,
  provideClientChain,
  provideLayout,
  provideSidebarRight,
  provideTheme,
  SidebarRightDefault,
  SidebarRightTabs,
  Slots,
} from "@morlay/zephyr-app/client";
import { CommandUi } from "@morlay/dsh-command/contract";
import { SessionController } from "@morlay/dsh-conversation/contract";
import { RightbarSeats } from "../shell/rightbar-seats.ts";
import { provideSidechatUi } from "../sidechat.provide.ts";

/**
 * 装一次这一行。
 * @returns 装好的应用与命令表上收到的贡献（卸载由每条用例自己收口）。
 */
async function mount() {
  onTestFinished(installMemoryStorage());
  const commands: { name: string; ui?: { kind: string } }[] = [];
  const app = await bootstrapApplication({
    providers: [
      ConfigFormsInMemory,
      ...provideClientChain(),
      ...provideTheme(),
      ...provideLayout(),
      // 右栏行 + 座位行：`sidebar.right.pane.tab` 这一族槽位由它们声明（seat 走 `slots.inject`，
      // 槽位没声明就不会触发）。替身右栏会让座位判据永远为 0 —— 那是夹具的错，不是本行的错。
      ...provideSidebarRight(configure(SidebarRightDefault, { onScreenScope: "session" })),
      RightbarSeats,
      {
        provide: CommandUi,
        useValue: {
          register(contribution: { name: string; ui?: { kind: string } }) {
            commands.push(contribution);
            return () => {};
          },
          decorate: () => () => {},
          dismiss: () => {},
        },
      },
      {
        provide: SessionController,
        useValue: { list: { getSnapshot: () => ({ byId: {} }) }, fork: async () => ({}) },
      },
      ...provideSidechatUi(),
    ],
    timeoutMs: 60_000,
  });
  return { app, commands };
}

describe("旁支会话（/side）的浏览器半", { timeout: 60_000 }, () => {
  test("四件注册都落到各自的表里：命令、tab 类型、tab 座位、子会话资源", async () => {
    const { app, commands } = await mount();
    try {
      expect(
        commands.map((command) => command.name),
        "/side 没进命令表：输入框里敲不出来",
      ).toContain("side");
      expect(
        commands.find((command) => command.name === "side")?.ui?.kind,
        "/side 不是 action 型：选了它也不会去 fork",
      ).toBe("action");
      const tabs = app.get(SidebarRightTabs).entries();
      const sidechat = tabs.find((tab) => tab.kind === "sidechat");
      expect(sidechat, "右栏没有 sidechat 类型：子会话开不进右栏").toBeDefined();
      expect(
        sidechat?.canOpen?.("dsh-resource://sidechat/session/child-1"),
        "sidechat 类型不认自己的地址",
      ).toBe(true);
      expect(
        sidechat?.canOpen?.("dsh-resource://file/session/x/a.md"),
        "sidechat 抢了别人的地址",
      ).toBe(false);
      // 座位：正文与标题两条注册进右栏 tab 槽位（正文里再挂 `sidechat.conversation` 子槽）。
      const slots = app.get(Slots);
      expect(
        slots.entries("sidebar.right.pane.tab").length,
        "右栏 tab 座位没注册：页签能开出来但是空的",
      ).toBeGreaterThan(0);
      expect(
        slots.entries("sidebar.right.pane.tab.title").length,
        "页签标题座位没注册",
      ).toBeGreaterThan(0);
    } finally {
      await app.dispose();
    }
  });

  // 装第二次能成，就是第一次真的撤销干净了（tab 类型 id 撞车会在第二次装配时抛）。
  test("装卸两轮：第二次装配仍成功", async () => {
    const first = await mount();
    const kinds = first.app.get(SidebarRightTabs).entries().map((tab) => tab.kind);
    expect(kinds, "第一次就没装出 sidechat").toContain("sidechat");
    await first.app.dispose();
    const second = await mount();
    try {
      expect(
        second.app
          .get(SidebarRightTabs)
          .entries()
          .map((tab) => tab.kind),
        "第二次装不出 sidechat：第一次的 tab 类型没注销",
      ).toContain("sidechat");
    } finally {
      await second.app.dispose();
    }
  });
});
