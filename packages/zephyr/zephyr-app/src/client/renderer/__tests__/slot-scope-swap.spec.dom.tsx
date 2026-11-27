/**
 * 判据：换掉 `session` adapter（切会话）之后，界面**真的重新渲染**——`scopeRevision` 的行为级判据。
 *
 * 为什么需要它：`SlotsDefault.bumpScopeRevision()` 只有「版本号变了并通知」这一条值级断言；
 * 上游渲染器（`ScopeProvider`）靠这个通知重新解析 `host.scope(scope)`，没有通知就是「渲染器一直握着旧 adapter」——
 * 症状是切会话后 UI 停在上一棵树，且不报错。
 *
 * 这条不靠 `scopeRevisionSnapshot()` 一类的读面（那是给测试开产品契约的洞）：只渲染、只断言屏幕上是什么。
 */
import { bootstrapApplication } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { Slots } from "../slots.contract.ts";
import { SlotsDefault } from "../slots.service.ts";
import { UiRenderer } from "../ui-renderer.contract.ts";
import { UiRendererDefault } from "../ui-renderer.service.ts";

/**
 * 一份最小 scope adapter：`current` 的 binding 带 `key`（`session` 作用域要求有会话身份）与一个 `session` hook。
 * @param key - 会话身份（binding 的 `key`）。
 * @param label - `useSession()` 读到的值（用例据它断言渲染结果）。
 * @returns 装得进 `installScope` 的 adapter。
 */
function sessionAdapter(key: string, label: string) {
  const session = { getSnapshot: () => ({ id: label }), subscribe: () => () => {} };
  // `ctx` 是上游渲染器的会话代际键（`sessionGenerationKeyOf` 用它做 WeakMap key）：这里只要是个稳定对象。
  const binding = { key, ctx: { key }, hooks: { session }, keyedHooks: {}, props: {} };
  const source = { getSnapshot: () => binding, subscribe: () => () => {} };
  return {
    current: source,
    bindingSource: () => source,
    // `SessionProvider` 座位的语义：有会话就渲染会话体（上游 `renderSessionArea` 同形）。
    renderArea: (current: { key?: string }, props: { children?: unknown }): unknown =>
      current.key === undefined ? null : props.children,
  };
}

/** 被断言的那一块：读 `useSession()` 的会话身份并把它渲染成文本。 */
function Probe(props: {
  useSession?: (selector: (session: { id: string }) => string) => string;
}): unknown {
  const id = props.useSession?.((session) => session.id);
  return <span data-probe="">{id ?? "none"}</span>;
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
      providers: [SlotsDefault, UiRendererDefault],
      timeoutMs: 10_000,
    });
    let unmount: (() => void) | undefined;
    try {
      const slots = app.get(Slots);
      const undoScope = slots.installScope("session", sessionAdapter("s1", "s1") as never);
      slots.register(
        {
          name: "root",
          id: "probe-shell",
          children: { "probe.area": { kind: "single", scope: "session" } },
        } as never,
        Shell as never,
      );
      slots.register({ name: "probe.area" } as never, Probe as never);
      unmount = app.get(UiRenderer).mount(container);
      await vi.waitFor(
        () => {
          expect(container.innerHTML, "adapter A 的会话身份要渲染出来").toContain("s1");
        },
        { timeout: 5_000, interval: 10 },
      );
      // 切会话：撤掉 A、装 B（同一拍内完成，渲染器不该看到「没有 adapter」的中间态）。
      undoScope();
      slots.installScope("session", sessionAdapter("s2", "s2") as never);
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
