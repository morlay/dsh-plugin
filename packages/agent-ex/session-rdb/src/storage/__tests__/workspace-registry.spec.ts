import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { SessionId } from "@morlay/dsh-session/contract";
import { StorageHub as Storage } from "@morlay/dsh-storage";
import { StorageDomainPlugin as StorageDomain } from "@morlay/dsh-storage";
import type { WorkspaceRegistry } from "@morlay/dsh-workspace";
import { WorkspacePlugin as Workspace } from "@morlay/dsh-workspace";
import { meta } from "@morlay/dsh-session/testing";
import {
  createCtx,
  mountOnto,
  type MountedContext as Context,
} from "../../__tests__/support/base.ts";
import { numberOf, textOf } from "../../__tests__/support/sqlite.ts";
import { recordView } from "../../data/record.ts";

async function waitFor<T>(read: () => T | undefined, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting for the service");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// 注册表的读面**取自契约**，不手抄：成员或行形状变了，这里编译失败而不是静默漂移。
type WorkspaceFace = Pick<
  WorkspaceRegistry,
  "create" | "list" | "archivedSessionIds" | "archiveSession"
>;

/**
 * 把 `workspaceRegistry` 服务按**方法面**读成 `WorkspaceFace`。
 *
 * 这条实现不 `extend` 抽象类（`instanceof` 在这里必假），所以核「四个成员在不在」，绑一个同形状的面，
 * 方法从面上取出后按原绑定调用（Proxy 回落面是 `this` 敏感的）。
 * @param value - `ctx.get("workspaceRegistry")` 的原值。
 * @returns 面；成员不齐时 `undefined`（`waitFor` 会继续等装配）。
 */
function workspaceFaceOf(value: unknown): WorkspaceFace | undefined {
  const face = recordView(value);
  if (face === undefined) return undefined;
  const create = face["create"];
  const list = face["list"];
  const archiveSession = face["archiveSession"];
  if (typeof create !== "function" || typeof list !== "function") return undefined;
  if (typeof archiveSession !== "function") return undefined;
  if (!Array.isArray(face["archivedSessionIds"])) return undefined;
  // 每个成员都按原绑定转发（`Reflect.apply` 的返回原样给调用方：同步/异步由契约那一侧决定）。
  return {
    create: (path) => Reflect.apply(create, face, [path]),
    list: () => Reflect.apply(list, face, []),
    archiveSession: (sessionId) => Reflect.apply(archiveSession, face, [sessionId]),
    // `archivedSessionIds` 是**活的**（注册表每次现读），所以这里也得是取值器：
    // 建成数组快照的话，之后归档的会话永远读不到。
    get archivedSessionIds(): readonly SessionId[] {
      const ids = recordView(face)?.["archivedSessionIds"];
      if (!Array.isArray(ids)) throw new TypeError("[workspace spec] 注册表没有 archivedSessionIds");
      return ids.map((id) => SessionId(String(id)));
    },
  };
}

async function harness(
  dbPath: string,
  project: string,
): Promise<{
  ctx: Context;
  registry: WorkspaceFace;
  canonical: string;
  dispose: () => Promise<void>;
}> {
  const canonical = await realpath(project);
  const ctx = createCtx();
  await ctx.plugin(Storage);
  await ctx.plugin(StorageDomain, { backend: "rdb" });
  const fiber = await mountOnto(ctx, { config: { type: "sqlite", path: dbPath } });
  await ctx.plugin(Workspace);
  const registry = await waitFor(() => workspaceFaceOf(ctx.get("workspaceRegistry")));
  return { ctx: fiber.ctx, registry, canonical, dispose: () => fiber.dispose() };
}

async function seedSession(ctx: Context, id: string, cwd: string): Promise<SessionId> {
  const sessionId = SessionId(id);
  const live = ctx.sessions.create(sessionId, { meta: meta(id, cwd) });
  await ctx.sessions.flush(live);
  return sessionId;
}

// 归属只住在 workspace 文档里（`t_storage_records` 的 `workspace / workspaces` 行），顺序就是数组顺序。
function membershipIds(dbPath: string): string[] {
  const db = new DatabaseSync(dbPath);
  try {
    const rows = db
      .prepare(
        "SELECT f_key, f_value FROM t_storage_records WHERE f_domain = 'workspace' AND f_table = 'workspaces'",
      )
      .all();
    // 逐格按列名读；文档里的 `sessionIds` 也按记录读。
    return rows.flatMap((row) => {
      const sessionIds = recordView(JSON.parse(textOf(row, "f_value")))?.["sessionIds"];
      if (!Array.isArray(sessionIds)) throw new TypeError("[workspace spec] 文档里没有 sessionIds");
      return sessionIds.map(String);
    });
  } finally {
    db.close();
  }
}

describe("official workspace registry over the rdb storage backend", () => {
  test("attaches, reorders, and detaches membership as durable rows", async () => {
    const root = await mkdtemp(join(tmpdir(), "workspace-registry-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const project = join(root, "project");
    await mkdir(project, { recursive: true });
    const dbPath = join(root, "sessions.sqlite");
    const h = await harness(dbPath, project);
    try {
      const workspace = await h.registry.create(project);
      for (const id of ["s1", "s2", "s3"]) {
        await workspace.attachSession(await seedSession(h.ctx, id, h.canonical));
      }

      expect(workspace.sessionIds.map(String)).toEqual(["s3", "s2", "s1"]);
      expect(membershipIds(dbPath)).toEqual(["s3", "s2", "s1"]);

      await workspace.insertSessionBefore(SessionId("s1"), SessionId("s3"));
      expect(workspace.sessionIds.map(String)).toEqual(["s1", "s3", "s2"]);
      expect(membershipIds(dbPath)).toEqual(["s1", "s3", "s2"]);

      await workspace.detachSession(SessionId("s3"));
      expect(workspace.sessionIds.map(String)).toEqual(["s1", "s2"]);
      expect(membershipIds(dbPath)).toEqual(["s1", "s2"]);
    } finally {
      await h.dispose();
    }
  });

  test("keeps an archived session that was never materialized across a restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "workspace-archive-ghost-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const project = join(root, "project");
    await mkdir(project, { recursive: true });
    const dbPath = join(root, "sessions.sqlite");

    const first = await harness(dbPath, project);
    try {
      await first.registry.create(project);

      const phantom = SessionId("phantom");
      first.ctx.sessions.create(phantom, { meta: meta("phantom", first.canonical) });
      await first.registry.archiveSession(phantom);
      expect(first.registry.archivedSessionIds.map(String)).toEqual(["phantom"]);

      const db = new DatabaseSync(dbPath);
      try {
        const row = db
          .prepare(
            "SELECT f_head_sequence, f_cwd, f_seed_length, f_archived_at FROM t_sessions WHERE f_session_id = 'phantom'",
          )
          .get();
        expect(numberOf(row, "f_head_sequence")).toBe(-1);
        expect(row?.["f_cwd"]).toBeNull();
        expect(row?.["f_seed_length"]).toBeNull();
        expect(numberOf(row, "f_archived_at")).toBeGreaterThan(0);
      } finally {
        db.close();
      }
    } finally {
      await first.dispose();
    }

    const second = await harness(dbPath, project);
    try {
      expect(second.registry.archivedSessionIds.map(String)).toEqual(["phantom"]);
    } finally {
      await second.dispose();
    }
  });

  test("keeps the archive mark when a ghost session is later materialized", async () => {
    const root = await mkdtemp(join(tmpdir(), "workspace-archive-late-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const project = join(root, "project");
    await mkdir(project, { recursive: true });
    const dbPath = join(root, "sessions.sqlite");

    const first = await harness(dbPath, project);
    try {
      await first.registry.create(project);
      const phantom = SessionId("late");
      const live = first.ctx.sessions.create(phantom, { meta: meta("late", first.canonical) });
      await first.registry.archiveSession(phantom);

      await first.ctx.sessions.flush(live);
      expect(first.registry.archivedSessionIds.map(String)).toEqual(["late"]);
    } finally {
      await first.dispose();
    }

    const second = await harness(dbPath, project);
    try {
      expect(second.registry.archivedSessionIds.map(String)).toEqual(["late"]);
      const db = new DatabaseSync(dbPath);
      try {
        const row = db
          .prepare("SELECT f_cwd, f_archived_at FROM t_sessions WHERE f_session_id = 'late'")
          .get();
        expect(textOf(row, "f_cwd")).toBe(second.canonical);
        expect(numberOf(row, "f_archived_at")).toBeGreaterThan(0);
      } finally {
        db.close();
      }
    } finally {
      await second.dispose();
    }
  });

  test("reloads membership order and archive state after a restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "workspace-restart-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const project = join(root, "project");
    await mkdir(project, { recursive: true });
    const dbPath = join(root, "sessions.sqlite");

    const first = await harness(dbPath, project);
    try {
      const workspace = await first.registry.create(project);
      for (const id of ["a", "b", "c"]) {
        await workspace.attachSession(await seedSession(first.ctx, id, first.canonical));
      }
      await workspace.insertSessionBefore(SessionId("a"));
      await first.registry.archiveSession(SessionId("b"));
    } finally {
      await first.dispose();
    }

    const second = await harness(dbPath, project);
    try {
      const [workspace] = second.registry.list();
      expect(workspace?.path).toBe(second.canonical);

      expect(workspace?.sessionIds.map(String)).toEqual(["c", "b", "a"]);
      expect(second.registry.archivedSessionIds.map(String)).toEqual(["b"]);
    } finally {
      await second.dispose();
    }
  });
});
