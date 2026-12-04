// 长任务的取消面：`sessionAdmin/cancel` 给在飞的作业置位，`import` / `organize` 带着作业身份起手。
//
// 判据都落在 wire 上（`RemoteHandlers.invoke` 的入参与返回值）：取消是另一条 unary 调用，
// 结果只有「域码」一条通道——所以「取消」与别的失败一样按码分派。
import { SessionId } from "@morlay/dsh-session/contract";
import { SessionPersistence } from "@morlay/dsh-session-persistence";
import { RemoteHandlers } from "@morlay/zephyr-app";
import {
  describe,
  errorCodeOfWire,
  expect,
  test,
  valueOfWire,
} from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { startHarness, type Harness } from "../../__tests__/support/host.ts";
import { meta, oneTurnLogStepFirst } from "@morlay/dsh-session/testing";

async function start(): Promise<Harness> {
  const harness = await startHarness();
  onTestFinished(() => harness.dispose());
  return harness;
}


async function seed(harness: Harness, id: string): Promise<void> {
  const handle = await harness.app.get(SessionPersistence).create(meta(id, "/work"));
  await handle.append(oneTurnLogStepFirst());
  await handle.close();
}

describe("sessionAdmin 的取消面", () => {
  test("cancel 记下先到一步的取消：随后带同一 jobId 的覆盖导入带 SESSION_IMPORT_CANCELLED，目标会话原样", async () => {
    const harness = await start();
    const handlers = harness.app.get(RemoteHandlers);
    await seed(harness, "target");
    const exported = valueOfWire<{ zip: string }>(
      await handlers.invoke("sessionAdmin/export", { request: { sessionId: "target" } }),
    );

    // 取消比请求先到（用户点得比 wire 快）：宿主得记下这条 id。
    expect(
      valueOfWire<{ cancelled: boolean }>(
        await handlers.invoke("sessionAdmin/cancel", { request: { jobId: "job-1" } }),
      ),
    ).toEqual({ cancelled: true });

    const result = await handlers.invoke("sessionAdmin/import", {
      request: { zip: exported.zip, sessionId: "target", jobId: "job-1" },
    });
    expect(errorCodeOfWire(result), "取消要在解包与提交之前生效").toBe("SESSION_IMPORT_CANCELLED");

    // 目标会话原样：覆盖导入是一次事务，取消落在开事务之前。
    const reader = await harness.app.get(SessionPersistence).open(SessionId("target"), "read");
    const events = (await reader.read()).events;
    await reader.close();
    expect(events).toHaveLength(6);
  });

  test("取消整理：带 SESSION_ORGANIZE_CANCELLED，库里一行没动", async () => {
    const harness = await start();
    const handlers = harness.app.get(RemoteHandlers);
    await seed(harness, "org-keep");

    valueOfWire(await handlers.invoke("sessionAdmin/cancel", { request: { jobId: "org-1" } }));
    const result = await handlers.invoke("sessionAdmin/organize", { request: { jobId: "org-1" } });
    expect(errorCodeOfWire(result)).toBe("SESSION_ORGANIZE_CANCELLED");

    const rows = valueOfWire<{ items: { sessionId: string }[] }>(
      await handlers.invoke("sessionAdmin/rows", { request: {} }),
    );
    expect(rows.items.map((item) => item.sessionId)).toEqual(["org-keep"]);
  });

  test("没有 jobId 的整理照旧跑完（取消面是加法，不是替换）", async () => {
    const harness = await start();
    const handlers = harness.app.get(RemoteHandlers);
    const value = valueOfWire<{ rebuiltSessions: number; vacuumed: boolean }>(
      await handlers.invoke("sessionAdmin/organize", { request: {} }),
    );
    expect(value.vacuumed).toBe(true);
  });
});
