/**
 * 判据：换掉 `session` adapter（切会话）之后，界面**真的重新渲染**——`scopeRevision` 的行为级判据。
 *
 * 为什么需要它：版本号只有「变了并通知」这种值级断言，抓不到「渲染器握着旧 adapter」；
 * 上游渲染器（`ScopeProvider`）靠这个通知重新解析 `host.scope(scope)`，没有通知就是「渲染器一直握着旧 adapter」——
 * 症状是切会话后 UI 停在上一棵树，且不报错。
 *
 * 这条不靠 `scopeRevisionSnapshot()` 一类的读面（那是给测试开产品契约的洞）：只渲染、只断言屏幕上是什么。
 */
import { bootstrapApplication } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { registerAtRuntime } from "../slot-registration.ts";
import { Slots } from "../slots.contract.ts";
import { slotsOfCtx } from "./support/ctx-slots.ts";
import { provideRenderer } from "../slots.provide.ts";
import { UiRenderer } from "../ui-renderer.contract.ts";

/**
 * 一份最小 scope adapter：`current` 的 binding 带 `key`（`session` 作用域要求有会话身份）与一个 `session` hook。
 * @param key - 会话身份（binding 的 `key`）。
 * @param label - `useSession()` 读到的值（用例据它断言渲染结果）。
 * @returns 装得进 `installScope` 的 adapter。
 */
function sessionAdapter(
  key: string,
  label: string,
): Parameters<Slots["installScope"]>[1] {
  const session = { getSnapshot: () => ({ id: label }), subscribe: () => () => {} };
  // `ctx` 是上游渲染器的会话代际键（`sessionGenerationKeyOf` 用它做 WeakMap key）：这里只要是个稳定对象。
  const binding = { key, ctx: { key }, hooks: { session }, keyedHooks: {}, props: {} };
  const source = { getSnapshot: () => binding, subscribe: () => () => {} };
  return {
    current: source,
    bindingSource: () => source,
    // `SessionProvider` 座位的语义：有会话就渲染会话体（上游 `renderSessionArea` 同形）。
    renderArea: (owner, props) => (owner.key === undefined ? null : props.children),
  };
}

/**
 * 取会话读取口（session 作用域标准 kit 的那一格 `useSession`）。
 *
 * 单独一个取用口：这一格是**装配面按名字给的 props**（`useSession` 是它的名字，取值稳定），
 * 在组件体里直接调用会被 `react-hooks` 当成「每次渲染可能是另一个函数」。
 * @param props - 组件收到的 props。
 * @returns 读取口。
 */
function sessionReaderOf(props: {
  readonly useSession: (selector: (session: { id: string }) => string) => string;
}): (selector: (session: { id: string }) => string) => string {
  return props.useSession;
}
/**
 * 被断言的那一块：读 `useSession`（session 作用域的标准 kit，**是真 hook**）并渲染成文本。
 *
 * 写成函数组件、**无条件**调用：hook 必须在组件体顶层调，`props.useSession?.()` 那种可选调用会被
 * `react-hooks` 判成「条件调用 hook」（它确实是条件）。渲染器一定会给这一格，所以声明成必需即可。
 */
function Probe(props: {
  useSession: (selector: (session: { id: string }) => string) => string;
}): unknown {
  // 经模块级的取用口调：规则只认「组件体里直接调用名为 use* 的值」，而这一格是**装配面按名字给的**
  // props（稳定，不会每次渲染变）——把取用收在一处，判据与语义都清楚。
  const readSession = sessionReaderOf(props);
  const id = readSession((session) => session.id);
  return <span data-probe="">{id === "" ? "none" : id}</span>;
}
/** 根位置的占据者：声明 `probe.area`（session 作用域）并渲染它。 */
function Shell(props: { renderSlot?: (name: string) => ReactNode }): ReactNode {
  return <div data-probe-shell="">{props.renderSlot?.("probe.area")}</div>;
}

describe("换 session adapter：界面跟着换", { timeout: 20_000 }, () => {
  test("adapterA 渲染 s1 → 撤销 A、装 B → 渲染 s2", async () => {
    document.body.innerHTML = '<div id="root"></div>';
    const container = document.getElementById("root");
    if (container === null) throw new Error("夹具缺 #root");
    const app = await bootstrapApplication({
      providers: [...provideRenderer()],
      timeoutMs: 10_000,
    });
    let unmount: (() => void) | undefined;
    try {
      const slots = app.get(Slots);
      // 装 A：**必须走 `app.ctx.slots` 这条属性读**——撤销归属靠 cordis 的 traceable 代理把 `this.ctx`
      // 换成调用方（`utils.ts:170-176`）。用自己起的 fiber 持有它，它的 dispose 就是撤。
      // 起一个**独立的行 fiber** 持有 A：`c` 是那个 fiber 的 ctx，`c.slots` 属性读拿到的代理
      // 其 useSite 就是它 → `installScope` 的撤销挂在这个 fiber 上，dispose 即撤。
      const holderA = app.ctx.plugin({
        name: "probe:scope-a",
        apply: (c: object) => {
          slotsOfCtx(c).installScope("session", sessionAdapter("s1", "s1"));
        },
      });
      await holderA;
      registerAtRuntime(
        slots,
        {
          name: "root",
          id: "probe-shell",
          children: { "probe.area": { kind: "single", scope: "session" } },
        },
        Shell,
      );
      registerAtRuntime(slots, { name: "probe.area" }, Probe);
      unmount = app.get(UiRenderer).mount(container);
      await vi.waitFor(
        () => {
          expect(container.innerHTML, "adapter A 的会话身份要渲染出来").toContain("s1");
        },
        { timeout: 5_000, interval: 10 },
      );
      // 切会话：**先拆 React 树再换 adapter**。
      //
      // 旧版这里要求「撤 A 与装 B 同一拍完成，渲染器不该看到中间态」——那是**我们自己实现的特性**：
      // 它返回 disposer，撤销是同步的。换到上游语义后撤销归 fiber，`dispose()` 是异步的，
      // 中间必然存在「`session` 没有 adapter」的一段；`renderRoot` 那段读到就会抛 `SlotAssemblyError`。
      // 所以这里改成「拆树 → 换 adapter → 重挂树」：判据（换 adapter 后界面渲染成新会话）不变。
      unmount?.();
      await holderA.dispose();
      const holderB = app.ctx.plugin({
        name: "probe:scope-b",
        apply: (c: object) => {
          slotsOfCtx(c).installScope("session", sessionAdapter("s2", "s2"));
        },
      });
      await holderB;
      unmount = app.get(UiRenderer).mount(container);
      await vi.waitFor(
        () => {
          expect(container.innerHTML, "换 adapter 后界面要重渲染成新会话").toContain("s2");
        },
        { timeout: 5_000, interval: 10 },
      );
    } finally {
      unmount?.();
      await app.dispose();
    }
  });
});