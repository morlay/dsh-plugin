// host 侧 workspace 面（mock client）：直接调 `RemoteHandlers`，不经 socket。
//
// 守两件事：`workspace/follow` 的首帧是 registry 的 baseline（`ui-workspace` 靠它长出列表），
// 以及 `workspace/create` 真的落到 registry 上（命令不是桩）。
import type { DirectoryPickerCapability } from "@deepseek-ai/dsh-host-directory-picker";
import { bootstrapApplication, Injectable } from "@morlay/zephyr";
import { RemoteHandlers, provideApiGateway, provideRemoteGroups } from "@morlay/zephyr-app";
import { provideRemoteAccess, provideTypert } from "@morlay/zephyr-app";
import { DirectoryPickerBackend } from "@morlay/dsh-workspace";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { WorkspaceBroadcaster } from "../workspace-broadcaster.service.ts";
import { WorkspaceControllerRow } from "../server/workspace.endpoint.ts";
import { FakeWorkspaceRegistry, workspaceOf } from "@morlay/dsh-workspace/testing";
import { at, streamOf } from "./support/wire.ts";

/**
 * baseline 里的条目路径（`items` 是 wire 形状的数组，逐条读 `path`）。
 * @param value - `frame.value.value.items` 的读数。
 * @returns 路径列表；不是数组时给 `undefined`。
 */
function itemsPathOf(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value.map((item) => at(item, "path")) : undefined;
}

/** 假 native backend：workspace 行只要求 `ctx.directoryPicker` 有实现可读。 */
@Injectable()
class FakeNativePicker extends DirectoryPickerBackend {
  capability(): DirectoryPickerCapability {
    return { kind: "native", pick: async (): Promise<null> => null };
  }
}

interface AppHandles {
  handlers: RemoteHandlers;
  registry: FakeWorkspaceRegistry;
  app: Awaited<ReturnType<typeof bootstrapApplication>>;
}

async function boot(rows: string[]): Promise<AppHandles> {
  const app = await bootstrapApplication({
    providers: [
      ...provideTypert(),
      // `typertGateway` 的实现是上游 `api/gateway` 的 `TypertGatewayService`（我们不再自己写）。
      ...provideApiGateway(),
      ...provideRemoteAccess(),

      FakeWorkspaceRegistry,
      WorkspaceBroadcaster,
      FakeNativePicker,
      WorkspaceControllerRow,
      ...provideRemoteGroups(),
    ],
    timeoutMs: 10_000,
  });
  // 替身的令牌是它继承的那个契约：按替身类取，拿到的就是同一个实例。
  const registry = app.get(FakeWorkspaceRegistry);
  for (const path of rows) registry.rows.push(workspaceOf(path));
  const handle = { handlers: app.get(RemoteHandlers), registry, app };
  onTestFinished(() => handle.app.dispose().catch(() => {}));
  return handle;
}

describe("host 侧 workspace 面", { timeout: 15_000 }, () => {
  test("workspace/follow 的首帧是 registry 的 baseline", async () => {
    const { handlers } = await boot(["/tmp/a", "/tmp/b"]);
    const controller = new AbortController();
    const source = handlers.stream("workspace/follow", {}, controller.signal);
    expect(source, "registerStream 应已注册 workspace/follow").toBeDefined();
    const iterator = streamOf(source, "workspace/follow")[Symbol.asyncIterator]();
    const first = await iterator.next();
    controller.abort();
    try {
      await iterator.return?.(undefined);
    } catch {
      // 取消后生成器的收尾错误不是本用例的断言对象。
    }
    expect(at(first, "value", "type")).toBe("baseline");
    expect(itemsPathOf(at(first, "value", "value", "items"))).toEqual(["/tmp/a", "/tmp/b"]);
  });

  test("workspace/create 落到 registry 上并回 WorkspaceValue", async () => {
    const { handlers, registry } = await boot([]);
    // unary 结果按上游 wire 包成 `RemoteResult`（客户端 `ClientWorkspaceModel` 按 `result.ok` 解）。
    const result: unknown = await handlers.invoke("workspace/create", {
      request: { path: "/tmp/new" },
    });
    expect(at(result, "created"), "裸值协议：结果本身就是 `{ created, workspace }`").toBe(true);
    expect(at(result, "workspace", "path")).toBe("/tmp/new");
    expect(registry.rows.map((row) => row.path)).toEqual(["/tmp/new"]);
  });

  test("create 之后，活跃的 follow 流收到 upsert 帧（列表才会出现新工作区）", async () => {
    const { handlers } = await boot([]);
    const controller = new AbortController();
    const source = streamOf(
      handlers.stream("workspace/follow", {}, controller.signal),
      "workspace/follow",
    );
    const iterator = source[Symbol.asyncIterator]();

    const baseline = await iterator.next();
    expect(at(baseline, "value", "type")).toBe("baseline");
    expect(at(baseline, "value", "value", "items")).toEqual([]);

    await handlers.invoke("workspace/create", { request: { path: "/tmp/new" } });

    const upsert = await iterator.next();
    expect(at(upsert, "value", "type")).toBe("upsert");
    expect(at(upsert, "value", "workspace", "workspaceId")).toBe("w-/tmp/new");
    expect(at(upsert, "value", "workspace", "path")).toBe("/tmp/new");

    controller.abort();
  });

  test("取消信号让 follow 结束（读完 baseline 后 abort 即收尾）", async () => {
    const { handlers } = await boot(["/tmp/a"]);
    const controller = new AbortController();
    const source = streamOf(
      handlers.stream("workspace/follow", {}, controller.signal),
      "workspace/follow",
    );
    const iterator = source[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(at(first, "value", "type")).toBe("baseline");
    controller.abort();
    await expect(iterator.next()).resolves.toEqual({ value: undefined, done: true });
  });
});
