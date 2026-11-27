// 判据：上游换掉本行 `inject` 里的某个服务时，cordis 会卸掉我们的行再装回来（`_unload()` + `_reload()`）——
// 本 bundle 的 client 半必须**活过自己的 fiber**：行 provide 的服务随 fiber 走，注册进上游 `locale` 的字典也必须走。
//
// 两条断言，一条都不能少：
//   ① 重挂不抛（`locale.register` 对同一 ns + locale 二次注册会抛，`client/locale/src/client/index.ts:420-422`）；
//   ② 在场字典守恒：每个 namespace 恰好一份；行卸载之后归零。
//
// 三件替身照上游语义：
//   `locale`   同 ns + locale 二次注册抛与上游同一句；disposer 摘掉本次注册的那几个 locale（`:426-440`）。
//   `sessions` 可换实现的上游 provider：dispose 旧的 + 装新的 = 上游「实现换 uid」（本行 epoch 跟着变）。
//   本行      `dsh-bundle.client.ts` 的 `apply` 当一行装到宿主 ctx 上，`inject` 取发布线上同一份真值。
//
// 判据**不经替身绕开槽注册表**：宿主给的是真 `SlotsDefault`（`provideRenderer()`），本行重挂时
// `applySlotDeclaration()` 那一步照跑。它今天不会撞 `installLocale` 的 boot-once，因为本 bundle 的贡献行
// 全是 `@Slot({})` 空声明（没有 `locale` 面，也没有 `slotLocale()`）——`installLocale` 那一步空转。
// 一旦有行声明了 locale 面，重挂会先抛 `locale face already installed`，这条判据会红
// （债：`packages/zephyr/zephyr-app/.agents/debts/20261127-locale面重挂会抛boot-once.md`）。
//
// 与 `self-sufficiency.spec.ts` 同族：清单同样取 `clientProviders()`，测试与发布线装的是同一个东西。
import { bootstrapApplication } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { Locale, Slots, provideRenderer } from "@morlay/zephyr-app/client";
import { apply as clientApply, inject } from "../dsh-bundle.client.ts";

/** 宿主根 ctx（`bootstrapApplication` 的产物）：行装上去的那个面。 */
type HostCtx = Awaited<ReturnType<typeof bootstrapApplication>>["ctx"];

/** 在场字典：namespace → 已注册的 locale 集合（上游 `dicts` 表的形状：ns 的 map 建了就不删）。 */
const dicts = new Map<string, Set<string>>();

/** 每个 namespace 被 `register` 过几次（证明重挂真的重注册了，而不是被静默跳过）。 */
const registers = new Map<string, number>();

/**
 * 上游 `locale` 的替身：`register(ns, dicts)` 同语义（重复抛、返回摘除 disposer）。
 *
 * `bind` / `getSnapshot` / `subscribe` 只被渲染期用到，装配期给同形占位即可。
 */
const localeStub = {
  register: (ns: string, entries: Readonly<Record<string, unknown>>): (() => void) => {
    const locales = dicts.get(ns) ?? new Set<string>();
    dicts.set(ns, locales);
    for (const locale of Object.keys(entries)) {
      if (locales.has(locale)) {
        throw new Error(`locale namespace "${ns}" already has locale "${locale}"`);
      }
    }
    for (const locale of Object.keys(entries)) locales.add(locale);
    registers.set(ns, (registers.get(ns) ?? 0) + 1);
    return () => {
      const owner = dicts.get(ns);
      if (owner === undefined) return;
      for (const locale of Object.keys(entries)) owner.delete(locale);
    };
  },
  bind: () => (key: string) => key,
  getSnapshot: () => ({ revision: 0 }),
  subscribe: () => () => {},
};

/** 在场字典的快照（locale 排序，便于整份比对）。 */
function liveDictionaries(): Record<string, string[]> {
  return Object.fromEntries([...dicts].map(([ns, locales]) => [ns, [...locales].sort()]));
}

/** 本次挂载注册的两个字典 namespace 及其 locale（本 bundle 的字典都在 `zh` / `en`）。 */
const EXPECTED_DICTIONARIES = {
  conversationManager: ["en", "zh"],
  sessionEditor: ["en", "zh"],
};

/** `sessions` 的替身：与本包在渲染期真正读的面同形（`ui.provide.spec.dom.ts` 同一份）。 */
function sessionsStubOf(uid: string) {
  return {
    uid,
    refresh: async () => undefined,
    binding: () => undefined,
    scope: () => undefined,
  };
}

/** `remote` 的替身（上游 `dsh-client-remote` 的注册表；本包只经它转发，不在 `inject` 里）。 */
const remoteStub = {
  invoke: async () => ({ ok: true, value: { sessionId: "s1", queuedTurns: 0 } }),
};

/** `uiWorkspace` 的替身（上游 `ui-workspace` 的 client 行发布在根上）。 */
const workspaceStub = {
  archiveSession: async () => undefined,
  unarchiveSession: async () => undefined,
};

/**
 * 上游的一行：按名字发布实例（上游就是这么 `ctx.provide(...)` 的）。
 *
 * 发布走 fiber 的 effect，所以这一行卸载时服务跟着消失——正是「实现换 uid」的成因。
 * @param name - 服务名。
 * @param value - 替身实例。
 * @returns 可交给 `ctx.plugin` 的插件条目。
 */
function upstreamService(name: string, value: unknown) {
  return {
    name: `upstream-${name}`,
    apply(ctx: HostCtx): void {
      ctx.provide(name, value);
    },
  };
}

describe("上游换实现时本 bundle 的 client 行重挂", () => {
  test("重挂不抛，字典每个 ns 恰好一份，卸载后归零", async () => {
    // 宿主：真实的槽注册表（`slots`，我们的行要往它里面写）+ 四个按名字给的上游替身
    // （`locale` / `sessions` / `remote` / `uiWorkspace`：发布线上这四个名字都由上游行发布在根上）。
    const host = await bootstrapApplication({
      providers: [...provideRenderer(), { provide: Locale, useValue: localeStub }],
    });
    // 真注册表，不是替身：`installLocale` 的 boot-once 只在它上面存在（替身会把这一层绕过去）。
    expect(host.get(Slots).constructor.name).toBe("SlotsDefault");
    try {
      const firstSessions = host.ctx.plugin(upstreamService("sessions", sessionsStubOf("first")));
      await firstSessions;
      const remote = host.ctx.plugin(upstreamService("remote", remoteStub));
      await remote;
      const workspace = host.ctx.plugin(upstreamService("uiWorkspace", workspaceStub));
      await workspace;

      // 本行的 client 半：当一行装到宿主 ctx 上；`inject` 与发布线同一份真值。
      const ours = host.ctx.plugin({
        name: "@morlay/better-session",
        inject: [...inject],
        // cordis 把行 ctx 交给插件；`bootstrapApplication` 要我们的面，收窄与 `dsh-bundle.client.ts` 同一处。
        apply: (ctx: HostCtx) => clientApply(ctx as never),
      });
      await ours;

      // 首次挂载：两个字典 namespace 各一份，`bind` 拿到的是活的字典。
      expect(liveDictionaries()).toEqual(EXPECTED_DICTIONARIES);
      expect([...registers]).toEqual([
        ["conversationManager", 1],
        ["sessionEditor", 1],
      ]);

      // 上游换实现：撤掉旧的 `sessions`（本行随之卸载）→ 装新的（本行随之重载）。
      const remount = async (): Promise<void> => {
        await firstSessions.dispose();
        const secondSessions = host.ctx.plugin(
          upstreamService("sessions", sessionsStubOf("second")),
        );
        await secondSessions;
        await ours.await();
      };
      await expect(remount()).resolves.toBeUndefined();

      // 重挂之后仍是各一份：注册了两次、撤掉一次（撤漏就是线上那句 `already has locale`）。
      expect(liveDictionaries()).toEqual(EXPECTED_DICTIONARIES);
      expect([...registers]).toEqual([
        ["conversationManager", 2],
        ["sessionEditor", 2],
      ]);

      // ② 卸载归零：行没了，它注册的字典也不许留在上游注册表里。
      await ours.dispose();
      expect(liveDictionaries()).toEqual({ conversationManager: [], sessionEditor: [] });
    } finally {
      await host.dispose();
    }
  });
});
