// 判据：上游换掉本行 `inject` 里的某个服务时，cordis 会卸掉我们的行再装回来（`_unload()` + `_reload()`）——
// 本 bundle 的 client 半必须**活过自己的 fiber**：行 provide 的服务随 fiber 走，注册进上游 `locale` 的字典
// 与注册进上游槽注册表的条目都必须走。
//
// 三组断言，一条都不能少：
//   ① 重挂不抛（上游槽对同 key / 同 id 同 priority 二次注册会抛，`ui-slots/src/index.ts:1284,1291`；
//      `locale.register` 对同一 ns + locale 二次注册会抛，`client/locale/src/client/index.ts:420-422`）；
//   ② 在场字典守恒：每个 namespace 恰好一份；行卸载之后归零；
//   ③ 槽条目守恒：本 bundle 在各位置留下的条目重挂后**不翻倍、不丢失**，卸载后归零。
//
// ③ 是这条判据里唯一观测到 `applySlotDeclaration()` 的出口：位置没被声明时那些 `inject: true` 的注册
// 一直在等（上游 `inject` 对未声明的位置既不抛也不回调，`registry.ts:253-262`），于是「重挂真的重注册了」
// 在槽这一半是空的。位置在这里按生产声明方（`ui-chat` 的 chat 视图 `children`、`ui-layout` 的 `main` /
// `sidebar.panellist`）先声明出来。
//
// 三件替身照上游语义：
//   `locale`   同 ns + locale 二次注册抛与上游同一句；disposer 摘掉本次注册的那几个 locale（`:426-440`）。
//   `sessions` 可换实现的上游 provider：dispose 旧的 + 装新的 = 上游「实现换 uid」（本行 epoch 跟着变）。
//   本行      `dsh-bundle.client.ts` 的 `apply` 当一行装到宿主 ctx 上，`inject` 取发布线上同一份真值。
//
// 与 `self-sufficiency.spec.ts` 同族：清单同样取 `clientProviders()`，测试与发布线装的是同一个东西。
import { bootstrapApplication } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { Locale, Slots, provideRenderer, registerAtRuntime } from "@morlay/zephyr-app/client";
import { apply as clientApply, inject } from "../dsh-bundle.client.ts";
import { requireContext } from "./support/context.ts";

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

/** 一条空的占位组件（本 spec 只看账本与条目身份，不渲染）。 */
const Blank = (): null => null;

/**
 * 按生产声明方的形状声明本 bundle 要用到的三个位置。
 *
 * 形状照抄声明方（`ui-chat` 的 chat 视图 `children`；`ui-layout` 的 `main` / `sidebar.panellist`），
 * 走框架为「位置名只有运行期才知道」准备的适配口（`registerAtRuntime`：内部核形状，调用点不断言）。
 * 这三个位置不归本包所有：它们的 `inject` 面由声明它们的上游行给，我们只是先声明出来。
 * @param slots - 宿主注册表。
 */
function declareUpstreamPositions(slots: Slots): void {
  registerAtRuntime(
    slots,
    {
      name: "root",
      children: {
        "conversation.chat.node": { kind: "keyed", scope: "session" },
        main: { kind: "keyed", scope: "root" },
        "sidebar.panellist": { kind: "list", scope: "root" },
      },
    },
    Blank,
  );
}

/**
 * 本 bundle 在各位置留下的条目（keyed 位置按 `key` 落、list 位置按 `id` 落）。
 * @param slots - 宿主注册表。
 * @returns 位置 → 条目身份，按注册顺序。
 */
function entriesByPosition(slots: Slots): Record<string, (string | undefined)[]> {
  // `entries(key: string)` 在投影契约上已经放宽到运行期 key（`Slots` 的 `Key`），条目就是上游的 `StoredEntry`。
  const of = (name: string): (string | undefined)[] =>
    slots.entries(name).map((entry) => entry.options.key ?? entry.options.id);
  return {
    "conversation.chat.node": of("conversation.chat.node"),
    main: of("main"),
    "sidebar.panellist": of("sidebar.panellist"),
  };
}

/** 本 bundle 三次挂载期应当留下的条目（顺序 = `provideBetterSessionUi()` 的清单顺序）。 */
const EXPECTED_ENTRIES = {
  "conversation.chat.node": ["user", "steering"],
  main: ["conversations"],
  "sidebar.panellist": ["conversations"],
};

describe("上游换实现时本 bundle 的 client 行重挂", () => {
  test("重挂不抛，字典与槽条目各自守恒，卸载后归零", async () => {
    // 宿主：真实的槽注册表（`slots`，我们的行要往它里面写）+ 四个按名字给的上游替身
    // （`locale` / `sessions` / `remote` / `uiWorkspace`：发布线上这四个名字都由上游行发布在根上）。
    const host = await bootstrapApplication({
      providers: [...provideRenderer(), { provide: Locale, useValue: localeStub }],
    });
    try {
      const slots = host.get(Slots);
      // 位置由上游声明：本行那几条注册开的是「等声明出现再注册」，没有这步它们静默不发。
      declareUpstreamPositions(slots);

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
        // cordis 把行 ctx 交给插件：运行期就是本仓 `Context` 的那个对象，按形状判一次再交进去。
        apply: (ctx: HostCtx) => clientApply(requireContext(ctx, "行 ctx")),
      });
      await ours;

      // 首次挂载：两个字典 namespace 各一份；三个位置各留下它该留的条目。
      expect(liveDictionaries()).toEqual(EXPECTED_DICTIONARIES);
      expect([...registers]).toEqual([
        ["conversationManager", 1],
        ["sessionEditor", 1],
      ]);
      expect(entriesByPosition(slots)).toEqual(EXPECTED_ENTRIES);

      // 上游换实现：撤掉旧的 `sessions`（本行随之卸载）→ 装新的（本行随之重载）。
      const remount = async (): Promise<void> => {
        await firstSessions.dispose();
        const secondSessions = host.ctx.plugin(
          upstreamService("sessions", sessionsStubOf("second")),
        );
        await secondSessions;
        await ours.await();
      };
      // ① 重挂不抛：字典重复注册、槽同 key / 同 id 同 priority 二次注册都在这里抛。
      await expect(remount()).resolves.toBeUndefined();

      // 重挂之后仍是各一份：注册了两次、撤掉一次（撤漏就是线上那句 `already has locale`）。
      expect(liveDictionaries()).toEqual(EXPECTED_DICTIONARIES);
      expect([...registers]).toEqual([
        ["conversationManager", 2],
        ["sessionEditor", 2],
      ]);
      // 槽条目同理：条目数不翻倍（撤漏会在这里抛）也不丢失（重注册没发生就是空）。
      expect(entriesByPosition(slots)).toEqual(EXPECTED_ENTRIES);

      // ③ 卸载归零：行没了，它注册的字典与槽条目都不许留在上游注册表里。
      await ours.dispose();
      expect(liveDictionaries()).toEqual({ conversationManager: [], sessionEditor: [] });
      expect(entriesByPosition(slots)).toEqual({
        "conversation.chat.node": [],
        main: [],
        "sidebar.panellist": [],
      });
    } finally {
      await host.dispose();
    }
  });
});
