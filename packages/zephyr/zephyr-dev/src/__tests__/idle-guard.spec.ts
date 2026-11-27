// `IdleGuard` 的跨包证据 + 传输层忙碌判据的**晚挂载**证据。
//
// 两件事都按真装配的形状跑：`ServerHmr` 由 `devProviders()` 挂在**前一段**清单，而 wire 载体
// （`MuxServer`）在应用清单里、是**后一段**（`zephyr dev` 把 dev 行叠在应用清单之前，见
// `apps/zephyr-custom/src/zephyr.provide.ts` 的 `frameworkProviders()`）。
//
// **所以这里一律用两次 `bootstrapApplication` 共享同一份 ctx，不把两者塞进一份 `providers`**：
// 塞成一份时装配期也拿得到 mux，会把「`inject.optional` 在装配期求值 → 读到 `undefined` 且不再更新」
// 这个缺陷盖住（本用例上一版就是这么绿的：fixture 按「我们以为的装配」写，而真装配是两段）。
import {
  bootstrapApplication,
  configure,
  Injectable,
  provide,
  stub,
  type ProviderEntry,
} from "@morlay/zephyr";
import { IdleGuard, MuxServer } from "@morlay/zephyr-app";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { vi } from "vitest";
import { ServerHmr } from "../internal/server-hmr.ts";

/** 调度器的轮询周期（与 `server-hmr.spec.ts` 同频）。 */
const POLL_MS = 5;

/** 一条由「某个域」登记的空闲判据。 */
@Injectable({ multi: true })
class FakeGuard extends IdleGuard {
  /** 这个域现在忙不忙（用例直接改它）。 */
  busy = false;

  /**
   * @returns 不忙就是空闲。
   */
  isIdle(): boolean {
    return !this.busy;
  }
}

/**
 * 传输层替身：`inFlight()` 读用例的可变状态（`stub` 只给面，状态留在闭包里）。
 * @param state - 在途调用数（用例改它）。
 * @returns 装配条目。
 */
function transportOf(state: { inFlight: number }): ProviderEntry {
  return { provide: MuxServer, useValue: stub(MuxServer, { inFlight: () => state.inFlight }) };
}

/** 等几个轮询周期（不满足条件就让它继续等）。 */
async function waitTicks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4));
}

describe("IdleGuard 的装配面", () => {
  test("域登记的那条被 `ServerHmr` 收下：它说忙就不换树", async () => {
    // 前一段：调度行；后一段：wire 载体（本用例让它恒空闲）。
    // `pollMs` 必须压到 `POLL_MS`：默认 200ms 时「忙的时候没换树」是空断言（第一个 tick 都还没到）。
    const app = await bootstrapApplication({
      providers: provide([FakeGuard, ServerHmr], [configure(ServerHmr, { pollMs: POLL_MS })])(),
    });
    const late = await bootstrapApplication({
      ctx: app.ctx,
      providers: [transportOf({ inFlight: 0 })],
    });
    try {
      const hmr = app.get(ServerHmr);
      const [guard] = app.getAll(IdleGuard);
      if (!(guard instanceof FakeGuard)) {
        throw new Error("`IdleGuard` 没收到域登记的那条实现");
      }
      guard.busy = true;
      const restart = vi.fn(async (_files: readonly string[]) => {});
      hmr.install({ restart });
      hmr.notify("a.ts");
      await waitTicks();
      expect(restart, "域说忙时不许换树").not.toHaveBeenCalled();
      guard.busy = false;
      await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), {
        timeout: 1000,
        interval: POLL_MS,
      });
    } finally {
      await late.dispose();
      await app.dispose();
    }
  });

  test("传输层说忙就不换树：`MuxServer` 挂在后一段清单，调用时读才拿得到", async () => {
    const app = await bootstrapApplication({
      providers: provide([ServerHmr], [configure(ServerHmr, { pollMs: POLL_MS })])(),
    });
    const transport = { inFlight: 1 };
    const late = await bootstrapApplication({
      ctx: app.ctx,
      providers: [transportOf(transport)],
    });
    try {
      // 先钉住「两段」这个形状：调度行装配完之后，载体才在 ctx 上（派生名 `zephyr-mux-server`）。
      expect(
        app.ctx.get("zephyr-mux-server", false),
        "`MuxServer` 必须由后一段清单提供（否则这条判据证明不了晚挂载）",
      ).toBeDefined();
      const hmr = app.get(ServerHmr);
      const restart = vi.fn(async (_files: readonly string[]) => {});
      hmr.install({ restart });
      hmr.notify("a.ts");
      await waitTicks();
      expect(restart, "传输层有在途调用时不许换树").not.toHaveBeenCalled();
      transport.inFlight = 0;
      await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), {
        timeout: 1000,
        interval: POLL_MS,
      });
    } finally {
      await late.dispose();
      await app.dispose();
    }
  });
});
