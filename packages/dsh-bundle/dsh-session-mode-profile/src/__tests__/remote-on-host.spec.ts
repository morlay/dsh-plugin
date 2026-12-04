// 判据：**我们的组不走宿主的上游 `remote`** —— 它不出现在 `remote.<组>` 上，转发照样打到 wire。
//
// 为什么这么定：`remote` 是**上游组的注册表**（`ClientRemoteService`）。把我们的组注册进去要付三笔账：
// typert 严格描述符、直通 codec 占位、避开 `RemoteNamespaceService` 原型链上的保留名（`sessionMode/remove` 撞过）。
// 我们的组一条都用不到：转发只需要一个传输（`transport.invoke('<组>/<方法>', { args })`），两套装配里都成立。
//
// 两条断言：① 上游 `remote` 上**没有**我们的组；② 契约方法的转发照样打到传输（wire 形状 `{ args }`）。
import { bootstrapApplication, type ProviderEntry } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { RemoteTransport } from "@morlay/zephyr-app/client";
import { mountUpstreamRemote } from "@morlay/zephyr-app/testing";
import { SessionModeEndpointClient } from "@morlay/session-mode/ui";
import { bootstrapContextOf } from "../dsh-bundle.ts";

/** 一条 wire 调用的记录。 */
interface WireCall {
  readonly endpoint: string;
  readonly payload: unknown;
}

/**
 * 客户端的装配行：这一组 + 一条只记录调用的传输。
 *
 * 传输由**我们**提供（两套装配里都是），所以这里给它一个替身；`Remote` 由宿主给，我们不用它。
 * @param calls - 抓到调用的落点。
 * @returns 清单。
 */
function rowsOf(calls: WireCall[]): readonly ProviderEntry[] {
  return [
    SessionModeEndpointClient,
    {
      provide: RemoteTransport,
      useValue: {
        invoke: async (endpoint: string, payload: unknown) => {
          calls.push({ endpoint, payload });
          return { mode: "default", modes: [] };
        },
        openStream: () =>
          Object.assign((async function* none(): AsyncGenerator<never> {})(), {
            send: () => undefined,
            end: () => undefined,
          }),
        subscribe: () => () => undefined,
        answer: () => () => undefined,
        use: () => undefined,
      },
    },
  ];
}

describe("我们的组与宿主的上游 remote", () => {
  test("① 不出现在上游 `remote` 上（不注册、不撞保留名）", async () => {
    const upstream = await mountUpstreamRemote({ mode: "default", modes: [] });
    const client = await bootstrapApplication({
      providers: rowsOf([]),
      ctx: bootstrapContextOf(upstream.ctx),
    });
    try {
      // 装配之后，宿主的 `remote` 上不该多出我们这一组。
      expect(upstream.ctx.get("remote.sessionMode")).toBeUndefined();
    } finally {
      await client.dispose();
      await upstream.dispose();
    }
  });

  test("② 契约方法的转发照样打到 wire（不经过 remote）", async () => {
    const upstream = await mountUpstreamRemote({ mode: "default", modes: [] });
    const calls: WireCall[] = [];
    const client = await bootstrapApplication({
      providers: rowsOf(calls),
      ctx: bootstrapContextOf(upstream.ctx),
    });
    try {
      const result = await client.get(SessionModeEndpointClient).roster();
      // 转发返回的是**宿主给的裸值**（`SessionModeStore` 直接把 `roster()` 当 `SessionModeRoster` 用，没有 `unwrap`）。
      expect(result).toEqual({ mode: "default", modes: [] });
      // 无参方法：wire 载荷是 `{ args: {} }`（与上游 `{ args }` 同形）。
      expect(calls).toEqual([{ endpoint: "sessionMode/roster", payload: { args: {} } }]);
      // 并且宿主的 `remote` 上依然没有我们这一组：转发完全不经过它。
      expect(upstream.ctx.get("remote.sessionMode")).toBeUndefined();
    } finally {
      await client.dispose();
      await upstream.dispose();
    }
  });
});
