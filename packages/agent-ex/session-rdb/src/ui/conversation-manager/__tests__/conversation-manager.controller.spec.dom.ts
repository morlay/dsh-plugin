// 动作面闭环：列表 / 删除 / 导入 / 导出 / 整理 / 用量打在 `sessionAdmin` 组上，
// 归档与取消归档仍委托 `uiWorkspace`；成功路径刷新会话列表，失败路径带出宿主错误码。
import { bootstrapApplication } from "@morlay/zephyr";
import { SessionController } from "@morlay/dsh-conversation/contract";
import { UiWorkspace } from "@morlay/dsh-conversation/contract";
import { Remote, RemoteTransport } from "@morlay/zephyr-app/client";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { vi } from "vitest";
import { isRecord, recordView } from "../../shape.ts";
import { numberOf } from "../../../__tests__/support/sqlite.ts";

/**
 * 记到的一次调用里的请求体（`args` 是 wire 上的 JSON）：要哪一格就按记录读，缺了当场报。
 * @param call - 记到的那次调用（可能没有）。
 * @returns 请求体（`args.request`）。
 */
function requestOf(
  call: { readonly args: Readonly<Record<string, unknown>> } | undefined,
): Record<string, unknown> {
  const request = recordView(call?.args["request"]);
  if (request === undefined) throw new TypeError("[controller spec] 这次调用没有 request");
  return request;
}
import {
  ConversationManagerController,
  ConversationManagerRequestError,
} from "../conversation-manager.controller.ts";
import { SessionAdminEndpointClient } from "../session-admin.endpoint.client.ts";

interface Invocation {
  endpoint: string;
  args: Readonly<Record<string, unknown>>;
}

async function controllerWith(
  outcome: (endpoint: string) => Promise<unknown>,
  options: { workspace?: unknown; sessions?: unknown } = {},
): Promise<{
  face: ConversationManagerController["face"];
  calls: Invocation[];
  dispose: () => Promise<void>;
}> {
  const calls: Invocation[] = [];
  const remote = {
    invoke: async (endpoint: string, args: Readonly<Record<string, unknown>>) => {
      calls.push({ endpoint, args });
      return outcome(endpoint);
    },
  };
  const app = await bootstrapApplication({
    providers: [
      { provide: Remote, useValue: remote },
      {
        provide: RemoteTransport,
        useValue: {
          // transport 收的是 wire 的 `{ args }` 信封：按记录读那一格，缺了当场报。
          invoke: async (endpoint: string, payload: object) => {
            const args = recordView(payload)?.["args"];
            if (!isRecord(args)) throw new TypeError("[controller spec] transport 的 payload 没有 args");
            return await remote.invoke(endpoint, args);
          },
        },
      },
      {
        provide: UiWorkspace,
        useValue: options.workspace ?? {
          archiveSession: async () => undefined,
          unarchiveSession: async () => undefined,
        },
      },
      {
        provide: SessionController,
        useValue: options.sessions ?? { refresh: async () => undefined },
      },
      SessionAdminEndpointClient,
      ConversationManagerController,
    ],
    timeoutMs: 8_000,
  });
  return {
    face: app.get(ConversationManagerController).face,
    calls,
    dispose: () => app.dispose(),
  };
}

const ROWS = {
  ok: true,
  value: {
    total: 2,
    page: 1,
    pageSize: 20,
    items: [
      {
        sessionId: "s1",
        title: "留下的会话",
        origin: null,
        cwd: "/w",
        createdAt: 1,
        updatedAt: 2,
        archived: false,
        workspace: "工作区一",
      },
      {
        sessionId: "s2",
        title: null,
        origin: "subagent",
        cwd: null,
        createdAt: 1,
        updatedAt: 3,
        archived: true,
        workspace: null,
      },
    ],
  },
};

describe("对话管理动作面", () => {
  test("列表打 sessionAdmin/rows 并带回分页与行", async () => {
    const { face, calls, dispose } = await controllerWith(async () => ROWS);
    try {
      const page = await face.listRows({ page: 1, pageSize: 20 });
      expect(calls).toEqual([
        { endpoint: "sessionAdmin/rows", args: { request: { page: 1, pageSize: 20 } } },
      ]);
      expect(page.total).toBe(2);
      expect(page.items.map((row) => row.sessionId)).toEqual(["s1", "s2"]);
    } finally {
      await dispose();
    }
  });

  test("列表响应不可用时给出失败原因", async () => {
    const { face, dispose } = await controllerWith(async () => ({ ok: true, value: { total: 0 } }));
    try {
      await expect(face.listRows()).rejects.toThrow("会话列表响应不可用");
    } finally {
      await dispose();
    }
  });

  test("归档与取消归档委托 uiWorkspace", async () => {
    const archived: string[] = [];
    const unarchived: string[] = [];
    const { face, dispose } = await controllerWith(async () => ROWS, {
      workspace: {
        archiveSession: async (sessionId: string) => {
          archived.push(sessionId);
        },
        unarchiveSession: async (sessionId: string) => {
          unarchived.push(sessionId);
        },
      },
    });
    try {
      await face.archive("s1");
      await face.unarchive("s2");
      expect(archived).toEqual(["s1"]);
      expect(unarchived).toEqual(["s2"]);
    } finally {
      await dispose();
    }
  });

  test("归档失败时把 workspace 的未知会话折成会话不存在（页面据此给可读原因）", async () => {
    const { face, dispose } = await controllerWith(async () => ROWS, {
      workspace: {
        archiveSession: async () => {
          throw Object.assign(
            new Error("workspace session archive failed: session/not-found: gone"),
            {
              name: "WorkspaceArchiveError",
              rpcError: { code: "session/not-found", message: 'session "gone" not found' },
            },
          );
        },
        unarchiveSession: async () => undefined,
      },
    });
    try {
      await expect(face.archive("gone")).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    } finally {
      await dispose();
    }
  });

  test("删除打 sessionAdmin/delete 并刷新会话列表", async () => {
    const sessions = { refresh: vi.fn(async () => undefined) };
    const { face, calls, dispose } = await controllerWith(
      async () => ({ ok: true, value: { deleted: "s1" } }),
      { sessions },
    );
    try {
      await face.remove("s1");
      expect(calls).toEqual([
        { endpoint: "sessionAdmin/delete", args: { request: { sessionId: "s1" } } },
      ]);
      expect(sessions.refresh).toHaveBeenCalledTimes(1);
    } finally {
      await dispose();
    }
  });

  test("删除失败时带出宿主错误码且不刷新", async () => {
    const sessions = { refresh: vi.fn(async () => undefined) };
    const { face, dispose } = await controllerWith(
      async () => ({ ok: false, error: { code: "SESSION_NOT_ARCHIVED", message: "not archived" } }),
      { sessions },
    );
    try {
      await expect(face.remove("s1")).rejects.toBeInstanceOf(ConversationManagerRequestError);
      await expect(face.remove("s1")).rejects.toMatchObject({ code: "SESSION_NOT_ARCHIVED" });
      expect(sessions.refresh).not.toHaveBeenCalled();
    } finally {
      await dispose();
    }
  });

  test("导入 zip 走 base64 载荷并在导入后刷新", async () => {
    const sessions = { refresh: vi.fn(async () => undefined) };
    const { face, calls, dispose } = await controllerWith(
      async () => ({ ok: true, value: { sessionId: "session-imported" } }),
      { sessions },
    );
    try {
      const file = new File([new Uint8Array([1, 2, 3])], "session.zip", {
        type: "application/zip",
      });
      expect(await face.importZip(file)).toBe("session-imported");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.endpoint).toBe("sessionAdmin/import");
      const request = requestOf(calls[0]);
      const zip = request["zip"];
      expect(typeof zip).toBe("string");
      expect(String(zip)).not.toContain(",");
      // 导入只有一条路：请求里不带覆盖目标（覆盖是端点的能力，页面不给入口）。
      expect(request["sessionId"]).toBeUndefined();
      expect(sessions.refresh).toHaveBeenCalledTimes(1);
    } finally {
      await dispose();
    }
  });

  test("导入阶段按读取 → 写入回调", async () => {
    const stages: string[] = [];
    const { face, dispose } = await controllerWith(async () => ({
      ok: true,
      value: { sessionId: "session-new" },
    }));
    try {
      const file = new File([new Uint8Array([1, 2, 3])], "session.zip", {
        type: "application/zip",
      });
      await face.importZip(file, {
        onStage: (stage) => {
          stages.push(stage);
        },
      });
      expect(stages).toEqual(["reading", "committing"]);
    } finally {
      await dispose();
    }
  });

  test("取消导入：abort 信号翻成一次 sessionAdmin/cancel，作业身份与 import 请求上的那个是同一个", async () => {
    const controller = new AbortController();
    const { face, calls, dispose } = await controllerWith(async (endpoint) => {
      if (endpoint === "sessionAdmin/import") {
        // 用户在提交阶段点了取消：宿主据此把这次作业置位。
        controller.abort();
        return { ok: false, error: { code: "SESSION_IMPORT_CANCELLED", message: "cancelled" } };
      }
      return { ok: true, value: { cancelled: true } };
    });
    try {
      const file = new File([new Uint8Array([1, 2, 3])], "session.zip", {
        type: "application/zip",
      });
      await expect(face.importZip(file, { signal: controller.signal })).rejects.toMatchObject({
        code: "SESSION_IMPORT_CANCELLED",
      });
      const importCall = calls.find((call) => call.endpoint === "sessionAdmin/import");
      const cancelCall = calls.find((call) => call.endpoint === "sessionAdmin/cancel");
      const jobId = recordView(importCall?.args["request"])?.["jobId"];
      expect(jobId, "作业身份由调用方给（宿主不铸 id）").toBeTruthy();
      expect(cancelCall?.args).toEqual({ request: { jobId } });
    } finally {
      await dispose();
    }
  });

  test("导出落到浏览器下载：拿到 zip 后触发一次 anchor 点击", async () => {
    const created: string[] = [];
    const downloaded: string[] = [];
    // 直接装到 `URL` 上（`defineProperty` 不需要先把它断言成另一个形状）。
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: () => {
        const url = "blob:mock-" + String(created.length);
        created.push(url);
        return url;
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloaded.push(this.download);
    });
    const { face, calls, dispose } = await controllerWith(async () => ({
      ok: true,
      value: { filename: "s1.zip", zip: btoa("zip-bytes") },
    }));
    try {
      await face.exportZip("s1");
      expect(calls).toEqual([
        { endpoint: "sessionAdmin/export", args: { request: { sessionId: "s1" } } },
      ]);
      expect(created).toHaveLength(1);
      expect(downloaded).toEqual(["s1.zip"]);
    } finally {
      await dispose();
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  test("按筛选结果批量导出：命中集逐页收全，再逐条落成下载", async () => {
    const created: string[] = [];
    const downloaded: string[] = [];
    // 直接装到 `URL` 上（`defineProperty` 不需要先把它断言成另一个形状）。
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: () => {
        const url = "blob:mock-" + String(created.length);
        created.push(url);
        return url;
      },
    });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloaded.push(this.download);
    });
    const { face, calls, dispose } = await controllerWith(async (endpoint) => {
      if (endpoint === "sessionAdmin/rows") {
        const last = calls.at(-1);
        if (last === undefined) throw new Error("没有记到 rows 的调用");
        const request = requestOf(last);
        const page = numberOf(request, "page");
        const ids = page === 1 ? ["s1", "s2"] : ["s3"];
        return {
          ok: true,
          value: {
            page,
            pageSize: 200,
            total: 3,
            items: ids.map((sessionId) => ({
              sessionId,
              title: sessionId,
              origin: null,
              cwd: "/w",
              createdAt: 1,
              updatedAt: 2,
              archived: false,
              workspace: "工作区一",
            })),
          },
        };
      }
      return {
        ok: true,
        value: {
          items: ["s1", "s2", "s3"].map((sessionId) => ({
            sessionId,
            ok: true,
            filename: sessionId + ".zip",
            zip: btoa("zip-bytes"),
          })),
        },
      };
    });
    try {
      const result = await face.exportFiltered({ query: "会话", archived: "only" });
      // 一页一页收 id（端点每页上限 200），最后一枪带全部 id 批量导出。
      expect(calls.map((call) => call.endpoint)).toEqual([
        "sessionAdmin/rows",
        "sessionAdmin/rows",
        "sessionAdmin/exportMany",
      ]);
      expect(calls[2]?.args).toEqual({ request: { sessionIds: ["s1", "s2", "s3"] } });
      // 每条一份文件，文件名由宿主给（按会话）。
      expect(result.items).toHaveLength(3);
      expect(downloaded).toEqual(["s1.zip", "s2.zip", "s3.zip"]);
    } finally {
      await dispose();
      Reflect.deleteProperty(URL, "createObjectURL");
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  test("批量导入：多个 zip 一次请求，逐条结果交回并刷新", async () => {
    const sessions = { refresh: vi.fn(async () => undefined) };
    const { face, calls, dispose } = await controllerWith(
      async () => ({
        ok: true,
        value: {
          items: [
            { ok: true, sessionId: "new-1", filename: "session.v3.jsonl" },
            { ok: false, code: "SESSION_IMPORT_NO_ARTIFACT" },
          ],
        },
      }),
      { sessions },
    );
    try {
      const files = [
        new File([new Uint8Array([1])], "a.zip", { type: "application/zip" }),
        new File([new Uint8Array([2])], "b.zip", { type: "application/zip" }),
      ];
      const result = await face.importMany(files);
      expect(calls.map((call) => call.endpoint)).toEqual(["sessionAdmin/importMany"]);
      const zips = requestOf(calls[0])["zips"];
      if (!Array.isArray(zips)) throw new TypeError("[controller spec] 请求里没有 zips");
      expect(zips).toHaveLength(2);
      // remote 只走 JSON：每个包都是不带 data-url 头的 base64。
      expect(zips.every((zip) => typeof zip === "string" && !zip.includes(","))).toBe(true);
      expect(result.items).toHaveLength(2);
      expect(sessions.refresh).toHaveBeenCalledTimes(1);
    } finally {
      await dispose();
    }
  });

  test("用量统计打 usage 并把范围带上", async () => {
    const totals = {
      turns: 2,
      steps: 2,
      userInputs: 2,
      toolCalls: 1,
      inputTokens: 100,
      outputTokens: 65,
      cacheReadTokens: 0,
      reasoningTokens: 0,
      totalTokens: 165,
    };
    const { face, calls, dispose } = await controllerWith(async () => ({
      ok: true,
      value: { totals, subagent: totals, human: totals, buckets: [], sessions: [] },
    }));
    try {
      const report = await face.loadUsage("week");
      expect(calls).toEqual([
        { endpoint: "sessionAdmin/usage", args: { request: { range: "week" } } },
      ]);
      expect(report.totals.totalTokens).toBe(165);
    } finally {
      await dispose();
    }
  });

  test("用量统计响应不可用时给出失败原因", async () => {
    const { face, dispose } = await controllerWith(async () => ({
      ok: true,
      value: { totals: {} },
    }));
    try {
      await expect(face.loadUsage("all")).rejects.toThrow("用量统计响应不可用");
    } finally {
      await dispose();
    }
  });
});
