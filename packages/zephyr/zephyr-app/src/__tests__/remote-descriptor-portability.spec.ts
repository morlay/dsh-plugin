// 判据：**一份 descriptor 两边都能挂** —— 上游的 `remote` 与我们的 `Remote`。
//
// 为什么是这条：扩展要跑在 A（我们的装配）与 B（dsh 宿主）里，「谁提供 `remote`」不该改变行为。
// 上游 `$mount` 只校验形状（`codec.mode === 'strict'` + `invocation.kind`），**调用期完全不碰参数 codec**：
// `prepareInvocation` 只把位置参数映射成 `args[parameter.wire]` 发 JSON（`index.ts:536-541`），
// `result.decode` 是可选（`index.ts:463`）。所以 `codec: { mode: 'strict' }` 只是**直通占位**，不是假造 codec：
// 我们 wire 上本来就是 JSON 命名参数，没有 encode/decode 要做。
//
// 四条判据：①上游能挂在我们的形状上并按 `remote.<ns>.<method>` 调 ②去掉 codec 上游拒绝（锁住约束）
// ③同一份也能挂到我们的 `Remote` ④两边读的是**同一个对象**（不是各写一份看起来一样）。
import { bootstrapApplication } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { mountUpstreamRemote, type WireCall } from "../testing/upstream-remote.ts";
import { provideClientConnection } from "../client/connection/index.ts";
import { provideClientRemote } from "../client/remote/provide.ts";
import { RemoteDefault } from "../client/remote/remote.service.ts";
import { Remote } from "../remote/remote.contract.ts";
import { RemoteGroup, RemoteMethod, remoteDescriptorsOf } from "../remote/index.ts";
import { callableOf, propertyOf } from "../client/shape.ts";

/**
 * 取动态面上的一格并当方法调（`remote.<ns>` 的运行期成员没有静态类型）。
 * @param face - 那个面。
 * @param name - 方法名。
 * @returns 调用口。
 * @throws 面上没有这个名字的方法。
 */
function methodOf(face: unknown, name: string): (...args: readonly unknown[]) => unknown {
  const method = callableOf(face, name);
  if (method === undefined) throw new Error(`[spec] 面上没有 ${name}`);
  return method;
}

/**
 * 一份**上游形状**的 descriptor（`remoteDescriptorsOf` 要产出的就是它）。
 *
 * `codec` 是直通占位：上游挂载期只读 `mode`，调用期不读别的字段。
 */
const DESCRIPTOR = {
  id: "sessionMode/roster",
  service: "sessionMode",
  namespace: "sessionMode",
  method: "roster",
  invocation: { kind: "direct" },
  parameters: [{ name: "request", wire: "request", source: "json", codec: { mode: "strict" } }],
  result: { mode: "strict" },
} as const;

/** 计数：`descriptors` 被读了几次 —— 用来证明两边读的是**同一个对象**（拷贝会让计数不再增长）。 */
let reads = 0;

/**
 * 两边共用的那一份 contribution（`descriptors` 走 getter 计数）。
 *
 * 判据 ④ 要的就是「只有这一份」：不是各写一份看起来一样，而是同一个对象被两边 `$mount` 读到。
 */
interface SharedContribution {
  readonly package: string;
  readonly descriptors: readonly unknown[];
}

// getter 写在字面量里：与 `defineProperty` 的 enumerable getter 同义，且不需要把返回值断言成带 getter 的类型。
const SHARED: SharedContribution = {
  package: "@morlay/session-mode",
  get descriptors(): readonly unknown[] {
    reads += 1;
    return [DESCRIPTOR];
  },
};

describe("一份 descriptor 两边都能挂", () => {
  test("① 上游 `$mount` 接受我们的形状，挂上后能按 `remote.<ns>.<method>` 调", async () => {
    const upstream = await mountUpstreamRemote({ mode: "default", modes: [] });
    try {
      await upstream.mount(SHARED);
      const result = await methodOf(upstream.ctx.get("remote.sessionMode"), "roster")({
        sessionId: "s1",
      });
      // 上游的组方法返回 `RemoteResult`（`{ ok, value }`），与我们 `faceOf` 的封装同形。
      expect(result).toEqual({ ok: true, value: { mode: "default", modes: [] } });
      // wire 形状与我们的 `transport.invoke` 同一口径：命名参数包在 `args` 里。
      expect(upstream.calls).toEqual([
        { endpoint: "sessionMode/roster", payload: { args: { request: { sessionId: "s1" } } } },
      ]);
    } finally {
      await upstream.dispose();
    }
  });

  test("② 去掉 codec：上游按 `reading 'mode'` 拒绝（锁住「必须给 strict codec」）", async () => {
    const upstream = await mountUpstreamRemote();
    try {
      const bare = {
        package: "@morlay/session-mode",
        descriptors: [
          { ...DESCRIPTOR, parameters: [{ name: "request", wire: "request", source: "json" }] },
        ],
      };
      await expect(upstream.mount(bare)).rejects.toThrow("reading 'mode'");
    } finally {
      await upstream.dispose();
    }
  });

  test("③ 同一份也能挂到我们的 `Remote`，面同样按位置参数可调", async () => {
    const calls: WireCall[] = [];
    const app = await bootstrapApplication({
      providers: [...provideClientConnection(), ...provideClientRemote()],
    });
    try {
      app.get(RemoteDefault).useTransport({
        invoke: async (endpoint: string, payload: unknown) => {
          calls.push({ endpoint, payload });
          return { mode: "default", modes: [] };
        },
        // 本判据不走流：空迭代器 + 空上行。缺了它 `RemoteTransport` 不成立（替身缺成员是替身的事）。
        openStream: () =>
          Object.assign((async function* none(): AsyncGenerator<never> {})(), {
            send: () => undefined,
            end: () => undefined,
          }),
      });
      const remote = app.get(Remote);
      await remote.$mount(SHARED);
      const result = await methodOf(propertyOf(remote, "sessionMode"), "roster")({
        sessionId: "s1",
      });
      expect(result).toEqual({ ok: true, value: { mode: "default", modes: [] } });
      expect(calls).toEqual([
        { endpoint: "sessionMode/roster", payload: { args: { request: { sessionId: "s1" } } } },
      ]);
    } finally {
      await app.dispose();
    }
  });

  test("⑤ `remoteDescriptorsOf` 的**产出**上游直接能挂（编译形状 = 上游形状）", async () => {
    const upstream = await mountUpstreamRemote({ mode: "default", modes: [] });
    try {
      // 契约就在本用例里声明：判的是「编译器产出的形状」，不是某个业务组。
      @RemoteGroup({ name: "specGroup" })
      class SpecEndpoint {
        @RemoteMethod()
        async roster(_request: { readonly sessionId: string }): Promise<unknown> {
          throw new Error("契约类未实现");
        }
      }
      await upstream.mount(remoteDescriptorsOf(SpecEndpoint));
      await methodOf(upstream.ctx.get("remote.specGroup"), "roster")({ sessionId: "s1" });
      expect(upstream.calls).toEqual([
        { endpoint: "specGroup/roster", payload: { args: { request: { sessionId: "s1" } } } },
      ]);
    } finally {
      await upstream.dispose();
    }
  });

  test("④ 两边读的是同一个对象（不是各写一份看起来一样）", async () => {
    const upstream = await mountUpstreamRemote();
    const app = await bootstrapApplication({
      providers: [...provideClientConnection(), ...provideClientRemote()],
    });
    try {
      reads = 0;
      await upstream.mount(SHARED);
      const upstreamReads = reads;
      reads = 0;
      await app.get(Remote).$mount(SHARED);
      const ourReads = reads;
      // 拷贝会让 `descriptors` 的 getter 不再被读：两边都必须读到**这一份**。
      expect(upstreamReads).toBeGreaterThan(0);
      expect(ourReads).toBeGreaterThan(0);
    } finally {
      await app.dispose();
      await upstream.dispose();
    }
  });
});