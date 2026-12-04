// `remote.workspaceFiles` 的宿主面：真 `FsSandbox` + 真沙箱策略，读/列都走真文件系统。
//
// 判据：`workspaceFiles/list` 列出临时目录里的真文件名；`workspaceFiles/read` 读回真内容。
// 只假两件外部东西：会话存储（给一条 header.cwd 指向临时目录的会话）与 AppEnv（路径指向临时目录）。
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsSandbox, SandboxPolicyDefault } from "@morlay/dsh-sandbox";
import { SessionStore, SessionStoreDefault } from "@morlay/dsh-session";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { provideSessionProjection } from "@morlay/dsh-session/server";
import { SessionPersistenceDefault } from "@morlay/dsh-session-persistence";
import { bootstrapApplication } from "@morlay/zephyr";
import { RemoteHandlers, provideApiGateway, provideRemoteGroups } from "@morlay/zephyr-app";
import { provideTypert } from "@morlay/zephyr-app";
import { AppEnv } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { WorkspaceFilesDefault } from "../server/workspace-files.service.ts";
import { WorkspaceFilesEndpointRow } from "../server/workspace-files.endpoint.ts";
import { at } from "./support/wire.ts";

const SESSION = "s1";

/** `AppEnv` 替身：路径全部指向本用例的临时目录（持久化落在这里）。 */
/** wire 回的 `RemoteResult`：按判别式收窄，不靠断言。 */
/** 一层普通对象（`in` 与下标读取的前提）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * wire 结果是**裸值**（与上游 `@Remote` 同协议）；这里只做"是不是对象"的收窄。
 * @param value - 端点返回值。
 * @returns 对象形态的结果，或 `undefined`。
 */
function okValueOf(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

/** 起真文件系统栈 + `workspaceFiles` 行；返回 handler 表与临时根。 */
async function boot(): Promise<{ handlers: RemoteHandlers; root: string }> {
  const root = await mkdtemp(join(tmpdir(), "dsh-workspace-files-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "第一行\n第二行\n", "utf8");
  await writeFile(join(root, "b.md"), "# b\n", "utf8");
  const app = await bootstrapApplication({
    providers: [
      ...provideTypert(),
      // `typertGateway` 的实现是上游 `api/gateway` 的 `TypertGatewayService`（我们不再自己写）。
      ...provideApiGateway(),
      ...provideSessionProjection(),

      { provide: AppEnv, useValue: createTestingAppEnv({ root: root }) },
      SessionPersistenceDefault,
      { provide: SandboxPolicyDefault, config: { mode: "workspace-write", workspaceRoot: root } },
      FsSandbox,
      // 真会话存储：会话的 header.cwd 指向这次用例的目录，作用域解析把它当 workspace 根。
      SessionStoreDefault,
      // 两行：适配行装上游 `WorkspaceFiles`，端点行继承契约把它注册到 wire 上。
      WorkspaceFilesDefault,
      WorkspaceFilesEndpointRow,
      ...provideRemoteGroups(),
    ],
    timeoutMs: 20_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  // 一条真会话：header.cwd 就是这次用例的临时根（`prepare` 不发布，`enter` + `announce` 才进表）。
  const sessions = app.get(SessionStore);
  const session = sessions.prepare(SessionId(SESSION), { meta: { cwd: root } });
  sessions.enter(session);
  sessions.announce(session);
  return { handlers: app.get(RemoteHandlers), root };
}

describe("workspaceFiles 的宿主面", { timeout: 30_000 }, () => {
  test("list 列出临时目录里的真文件名", async () => {
    const { handlers, root } = await boot();
    // 上游 `list` 要求**非空** path（`workspace-files/src/index.ts:391`）；列 workspace 根就传绝对根路径，
    // 响应里的 `path` 是 workspace 相对路径（根即空串）。
    const value = okValueOf(
      // wire 的名字就是契约的 `parameters` 声明（`sessionId` / `path`）：上游那条 descriptor 叫
      // `workspaceFileScopeId`，但两端都是我们自己，名字以契约为准。
      await handlers.invoke("workspaceFiles/list", { sessionId: SESSION, path: root }),
    );
    expect(value, `list 失败：${JSON.stringify(value)}`).toBeDefined();
    const entries = value?.entries;
    const names = Array.isArray(entries) ? entries.map((entry) => String(at(entry, "name"))) : undefined;
    expect(names?.toSorted((left, right) => left.localeCompare(right))).toEqual(["a.txt", "b.md"]);
    expect(Array.isArray(entries) && entries.every((entry) => at(entry, "type") === "file")).toBe(
      true,
    );
    expect(value?.path).toEqual("");
    expect(root).not.toEqual("");
  });

  test("read 读回文件真内容（带行窗口）", async () => {
    const { handlers } = await boot();
    const value = okValueOf(
      await handlers.invoke("workspaceFiles/read", {
        sessionId: SESSION,
        path: "a.txt",
        range: {},
      }),
    );
    expect(value, `read 失败：${JSON.stringify(value)}`).toBeDefined();
    // 页是按行拼的（不含文件末尾那个换行，与上游 `cutPage` 一致）。
    expect(value?.text).toEqual("第一行\n第二行");
    expect(value?.eof).toBe(true);
  });
});
