// 右栏端到端 · **装配级**：真 `provideSessionShell()`（真 adapter）+ 真 `RemoteDefault`（只换传输）。
//
// 验什么：两个座位各 1 条 + 渲染期四类崩溃分别 0（`slot entry crashed` / `useTabInfo` / React child /
// `SlotOwnershipError`）。**不验** `[data-sidebar-right-panel]`。
//
// 为什么停在装配级：panel 需要「有会话在屏」，而 `SessionController` 契约缺「当前会话」读面
// （`ui-session` 的 adapter 因此拿不到 selected）。补它 = 为一条夹具给契约开洞（产品侧无消费方，
// 真机已确认 panel 出现）。触发条件与不补的理由见 `zephyr/.agents/debts/20261126-SessionController缺当前会话读面.md`。
import { bootstrapApplication, configure, without } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { vi } from "vitest";
import {
  ConfigFormsInMemory,
  Slots,
  UiRenderer,
  provideClientChain,
  provideLayout,
  provideSidebarRight,
  provideTheme,
  SidebarRightDefault,
} from "@morlay/zephyr-app/client";
import {
  ProjectionsDefault,
  provideSessionShell,
  provideSessionStatusUi,
  provideSessions,
} from "@morlay/dsh-conversation/ui";
import { RightbarSeats } from "../shell/rightbar-seats.ts";
import { MockHost, MockHostTransport } from "@morlay/zephyr-app/testing";

/** 右栏需要的唯一一帧：`session/control` 的基线（空投影）。 */
async function* baselineFrames() {
  yield { type: "baseline", value: { projections: { s1: { asOfSeq: -1, values: {} } } } };
}

/**
 * 装配 + 挂载，按行序参数化（防「靠清单顺序碰巧对」）。
 * @param sessionShellFirst - `provideSessionShell()` 是否排在 `provideSessions()` 之前。
 * @returns 断言用的句柄与清理函数。
 */
async function mountRightbar(sessionShellFirst: boolean) {
  document.body.innerHTML = '<div id="root"></div>';
  const container = document.getElementById("root");
  if (container === null) throw new Error("夹具缺 #root");
  const errors: string[] = [];
  const consoleError = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  // warn 也收：装配期的首拉时序只能从这里看见（见下面那条断言）。
  const warnings: string[] = [];
  const consoleWarn = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  });
  const shell = [...provideSessionShell()];
  const host = new MockHost(
    {
      // 帧信封照桥的输出（`{ ok, value }`），行标识字段是上游的 `sessionId`。
      "session/list": () => ({
        ok: true,
        value: { items: [{ sessionId: "s1", title: "会话一", updatedAt: 0 }] },
      }),
    },
    { "session/control": () => baselineFrames() },
  );
  const app = await bootstrapApplication({
    providers: [
      ConfigFormsInMemory,
      ...provideClientChain(),
      ...provideTheme(),
      ...provideLayout(),
      // 只换传输（不替 `Remote` 的语义）：换装行排在消费方之前，装配期那几条请求也走 mock 宿主。
      { provide: MockHost, useValue: host },
      MockHostTransport,
      // 真机同款：`ui-session` 需要的子服务行（缺它整段 apply 不执行）。
      ...provideSessionStatusUi(),
      ...provideSessions(without(ProjectionsDefault)),
      ...(sessionShellFirst ? shell : []),
      ...(sessionShellFirst ? [] : shell),
      ...provideSidebarRight(configure(SidebarRightDefault, { onScreenScope: "session" })),
      RightbarSeats,
    ],
    timeoutMs: 30_000,
  } as never);
  // 装配级判据**不需要**拉目录：`reconnect()` / `refresh()` 是为了「有会话在屏」（panel），
  // 而那条已移到真机验收（见 debts/20261126-SessionController缺当前会话读面.md）。
  // 这里只验「装配起来 + 渲染不崩」，所以不碰目录，也就不依赖 `remote.session` 的挂载时序。
  const slots = app.get(Slots);
  const unmount = app.get(UiRenderer).mount(container);
  return {
    app,
    slots,
    container,
    errors,
    warnings,
    unmount,
    dispose: async () => {
      unmount();
      consoleError.mockRestore();
      consoleWarn.mockRestore();
      await app.dispose();
    },
  };
}

describe("右栏端到端（装配级）", { timeout: 60_000 }, () => {
  for (const sessionShellFirst of [true, false]) {
    test(`行序 ${sessionShellFirst ? "sessionShell 先" : "sessionShell 后"}：两个座位各 1 条，渲染期无崩溃`, async () => {
      const handle = await mountRightbar(sessionShellFirst);
      try {
        expect(handle.slots.entries("rightbar" as never).length, "rightbar 座位").toBe(1);
        expect(
          handle.slots.entries("rightbar.session" as never).length,
          "rightbar.session 座位",
        ).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 800));
        const html = handle.container.innerHTML;
        expect(html, "root 树应渲染出来").toContain('data-slot="root"');
        expect(
          handle.errors.filter((m) => /slot entry crashed/.test(m)),
          "slot entry crashed",
        ).toHaveLength(0);
        expect(
          handle.errors.filter((m) => /useTabInfo is not a function/.test(m)),
          "useTabInfo",
        ).toHaveLength(0);
        expect(
          handle.errors.filter((m) => /Objects are not valid as a React child/.test(m)),
          "React child",
        ).toHaveLength(0);
        expect(
          handle.errors.filter((m) => /SlotOwnershipError/.test(m)),
          "SlotOwnershipError",
        ).toHaveLength(0);

        // 装配期的首拉必须等 session 组挂上（SessionEndpointClient.onInit 是 async）：不等的话
        // 首次 session/list 打在「组还没挂载」上，请求根本没发出去——真机症状是「首次打开会话列表是空的」，
        // 一直被当成「还没加载」。这条判据就是从 stderr 的「首次拉取目录失败」转过来的。
        expect(
          handle.warnings.filter((m) => /首次拉取目录失败/.test(m)),
          "首次拉取目录失败：首拉必须等 session 组挂载之后再发",
        ).toHaveLength(0);
      } finally {
        await handle.dispose();
      }
    });
  }
});
