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
// 本用例自己给的是部署值：端口 `0`（系统分配，并行 spec 不互抢）、三项路径与 `DSH_HOME` 各一个本次 tmpdir。
import { connect } from "node:net";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { bootstrapApplication, Debugger as DebuggerToken, type App } from "@morlay/zephyr";
import { configureWebStartup, WebServer } from "@morlay/zephyr-app/testing";
import { customProvidersOf } from "../zephyr.provide.ts";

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
 *
 * `DSH_HOME` 也指到本次用例的 tmpdir：`{DSH_HOME}/sandbox.toml` 是包内按**进程环境**取的
 * （不看我们给 `AppEnv` 的路径），不隔离的话这条用例会读、并在文件缺失时**创建**这台机器的
 * `~/.dsh/sandbox.toml`——机器上那份带规则或读不动就能让它红。
 * @param label - 第几次（诊断用）。
 * @returns 装配后的行数、失败行与端口。
 */
async function bootOnce(label: string): Promise<{
  readonly rows: number;
  readonly failed: string[];
  readonly port: number;
}> {
  // macOS 上 `/var` 指向 `/private/var`：不归一的话断言路径会对不上（夹具同样处理）。
  const root = await realpath(await mkdtemp(join(tmpdir(), "zephyr-host-boot-")));
  const home = await realpath(await mkdtemp(join(tmpdir(), "zephyr-host-boot-home-")));
  const previousHome = process.env["DSH_HOME"];
  process.env["DSH_HOME"] = home;
  try {
    return await bootIn(label, root);
  } finally {
    if (previousHome === undefined) Reflect.deleteProperty(process.env, "DSH_HOME");
    else process.env["DSH_HOME"] = previousHome;
    await rm(home, { recursive: true, force: true });
  }
}

/**
 * 真装配：假设 `DSH_HOME` 与 `root` 已经就位。
 * @param label - 第几次（诊断用）。
 * @param root - 本次用例的临时部署根。
 * @returns 装配后的行数、失败行与端口。
 */
async function bootIn(
  label: string,
  root: string,
): Promise<{
  readonly rows: number;
  readonly failed: string[];
  readonly port: number;
}> {
  // 三项路径是**部署值**（本层给），三件不同的事：装配根、数据根、起始目录。
  const providers = configureWebStartup({ port: 0 }).apply(
    customProvidersOf({
      dataDir: join(root, "data"),
      profileDir: root,
      defaultWorkingDirectory: root,
    }),
  );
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
  await app.dispose();
  // **卸载后端口必须关掉**：不关的话下一次装配会顶着上一次的 listener 跑，症状是「改了没生效」。
  expect(await acceptsConnection(port), `${label} 次卸载后端口必须关掉`).toBe(false);
  const left = await readdir(root);
  await rm(root, { recursive: true, force: true });
  // 卸载之后目录里该只剩我们给的那一项（`data`）：多出来的都是「没登记到卸载链上」的写入。
  expect(left, `卸载后残留：${left.join(", ")}`).toEqual(["data"]);
  return { rows: snapshot.rows.length, failed, port };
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
});
