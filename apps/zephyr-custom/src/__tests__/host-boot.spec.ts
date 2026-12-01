// 判据：**真机宿主半清单装得起来**（`customProvidersOf()` 被 boot 过）。
//
// 与浏览器半那条（`client/__tests__/client-boot.spec.dom.ts`）是同一件事的两半，理由也同：
// 装配层的清单判据里只有「清单不撞名」（只算名字、不 boot），于是**装配序**缺陷在测试里全绿、上真机即崩
// （task-25：依赖令牌没归一 → 消费者排到提供者之前 → `sidebarRightTabs 未初始化`）。
//
// 判的是什么、不判什么：
// - **判**：清单能装配、每一行的 `onInit` 都跑完（`rows` 全 `started`）、web 真的 listen 过、
//   卸载后端口真的关掉、能再装一次；
// - **不判**：端点行为（归各域 `__tests__`）、agent 真跑一轮（归能力层）、发布线（归 `apps/dsh`）。
//
// **它能带真端口进门禁**的三条门槛与证据记在 `zephyr-custom/.agents/designs/20261113-整装测试的分层与生命周期.md`；
// 本用例自己给的是部署值（端口 `0` + 三项路径各一个本次 tmpdir）；包内读的部署值也只经它们来，
// 所以这条用例不依赖机器上的 `~/.dsh`。
import { connect } from "node:net";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/zephyr/testing";
import {
  bootstrapApplication,
  Debugger as DebuggerToken,
  without,
  type App,
  type ProviderFeature,
} from "@morlay/zephyr";
import { configureWebStartup, WebServer } from "@morlay/zephyr-app/testing";
import { ToolRegistrations } from "@morlay/dsh-agent";
import { TimelineDefault } from "@morlay/dsh-timeline";
import { customProvidersOf } from "../zephyr.provide.ts";

/** timeline 宿主半注册的五个工具（上游 `tools.ts` 的名字，钉住是为了反向判据能点名）。 */
const TIMELINE_TOOLS = [
  "timeline_tree",
  "timeline_tasks",
  "timeline_pull",
  "timeline_read",
  "timeline_reply",
] as const;

/**
 * 端口上还有人在听吗：连一次，看是不是被立刻拒掉。
 * @param port - 端口。
 * @returns 连上了就是 `true`。
 */
async function acceptsConnection(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const settle = (open: boolean): void => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });
}

/**
 * 装一次真机宿主半清单：独立临时数据根 + 系统分配端口，跑完所有 `onInit`，卸载后删目录。
 * @param label - 第几次（诊断用）。
 * @param feature - 叠在清单上的变换（反向判据用 `without(行)`）。
 * @returns 装配后的行数、失败行、端口与模型可见的工具名。
 */
async function bootOnce(
  label: string,
  feature?: ProviderFeature,
): Promise<{
  readonly rows: number;
  readonly failed: string[];
  readonly port: number;
  readonly tools: readonly string[];
}> {
  // macOS 上 `/var` 指向 `/private/var`：不归一的话断言路径会对不上（夹具同样处理）。
  const root = await realpath(await mkdtemp(join(tmpdir(), "zephyr-host-boot-")));
  // 三项路径是**部署值**（本层给），三件不同的事：装配根、数据根、起始目录。
  const base = configureWebStartup({ port: 0 }).apply(
    customProvidersOf({
      dataDir: join(root, "data"),
      profileDir: root,
      defaultWorkingDirectory: root,
    }),
  );
  const providers = feature === undefined ? base : feature.apply(base);
  let app: App | undefined;
  try {
    app = await bootstrapApplication({ providers, timeoutMs: 180_000 });
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw new Error(
      `${label} 次装配失败：${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    );
  }
  const snapshot = app.get(DebuggerToken).diagnostics();
  const failed = snapshot.rows
    .filter((row) => row.state === "failed")
    .map((row) => `${row.name}：${row.reason ?? "(无原因)"}`);
  // `provideWeb()` 真的 listen 过：端口是系统分配的那个（不是缺省 3080，否则并行 spec 会互抢）。
  const server = app.tryGet(WebServer) as { readonly port?: number } | undefined;
  const port = server?.port ?? 0;
  expect(await acceptsConnection(port), `${label} 次装配后端口必须真的在听`).toBe(true);
  // 模型能看到的工具就是这些名字：它是**装配结果**，所以正反两条判据都从它身上读。
  // 读**注册项**而不是 `ToolRegistry.getAll()`：后者要先选出一个根注册表（本装配是 PTC 根，那条会抛
  // "The selected tool registry is unavailable"）；注册项读口就是为「列出这一作用域注册了哪些工具」开的。
  const tools = app
    .get(ToolRegistrations)
    .getAll()
    .map((tool) => tool.name);
  await app.dispose();
  // **卸载后端口必须关掉**：不关的话下一次装配会顶着上一次的 listener 跑，症状是「改了没生效」。
  expect(await acceptsConnection(port), `${label} 次卸载后端口必须关掉`).toBe(false);
  const left = await readdir(root);
  await rm(root, { recursive: true, force: true });
  // 卸载之后目录里该只剩我们给的那一项（`data`）：多出来的都是「没登记到卸载链上」的写入。
  expect(left, `卸载后残留：${left.join(", ")}`).toEqual(["data"]);
  return { rows: snapshot.rows.length, failed, port, tools };
}

describe("真机宿主半清单（customProvidersOf）", () => {
  test("装得起来：所有行 onInit 跑完、web 真的 listen 过、卸载干净", async () => {
    const first = await bootOnce("第 1");
    expect(first.failed, `装配失败的行：\n${first.failed.join("\n")}`).toEqual([]);
    expect(first.rows).toBeGreaterThan(100);
  }, 300_000);

  test("装第二次也成功：第一次 dispose 真的撤销了它注册的一切", async () => {
    const second = await bootOnce("第 2");
    expect(second.failed, `装配失败的行：\n${second.failed.join("\n")}`).toEqual([]);
  }, 300_000);

  // 上游实验包 timeline 的宿主半：它的产出是**五个工具**（没有服务面），所以判据读工具注册表。
  test("timeline 的宿主半装上了：五个 timeline_* 工具都在", async () => {
    const booted = await bootOnce("timeline");
    expect(booted.failed, `装配失败的行：\n${booted.failed.join("\n")}`).toEqual([]);
    expect(booted.tools).toEqual(expect.arrayContaining([...TIMELINE_TOOLS]));
  }, 300_000);

  // 反向：把行去掉，工具必须**消失**（不是「还在但没数据」）。去掉后装配本身仍要绿——那才说明
  // 它是一行可剔的装配行，而不是「删了就崩」的硬依赖。
  test("反向：without(TimelineDefault) → 五个工具消失，装配仍绿", async () => {
    const booted = await bootOnce("无 timeline", without(TimelineDefault));
    expect(booted.failed, `装配失败的行：\n${booted.failed.join("\n")}`).toEqual([]);
    expect(booted.tools.filter((name) => name.startsWith("timeline_"))).toEqual([]);
    expect(booted.rows).toBeGreaterThan(100);
  }, 300_000);
});
