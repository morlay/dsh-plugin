// 为什么留在根 `__tests__/`：标题既由 data 面写路径维护（`t_sessions` 列 + rewind 收回），又经 storage 面投影检查点直取（`cachedSnapshot`），跨两面。

import { describe, expect, storedEventOf, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SessionId, type SessionEvent } from "@morlay/dsh-session/contract";
import { meta, oneTurnLog } from "@morlay/dsh-session/testing";
import { SessionProjectionCacheRdb, titleOfEventData } from "@morlay/session-rdb";
import { createCtx, mountOnto } from "./support/base.ts";

// 造的是**盘上形状**的事件（与写路径落库的那一份同形）：走 `storedEventOf` 这个守卫，不用断言。
function titleEvent(title: string, seq: number): SessionEvent {
  return storedEventOf({
    type: "session/title",
    seq,
    time: seq + 1,
    data: { title, messageSeqs: [], source: "auto" },
  });
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function waitFor<T>(read: () => T | undefined, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting for the service");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("session title as session data", () => {
  test("serves the title straight from the session row when no checkpoint row exists", async () => {
    const root = await tempDir("session-title-");
    const dbPath = join(root, "sessions.sqlite");
    const ctx = createCtx();
    const fiber = await mountOnto(ctx, { config: { type: "sqlite", path: dbPath } });
    try {
      // 检查点缓存按**本包实现类**的令牌取（那一行的 `@Injectable` 就是它；契约那份是 `implements`，
      // 令牌不相等，装配里没有它）。`ctx.get(名字)` 只回 `unknown`，取回来还得再断言一次。
      const cache = await waitFor(() => fiber.get(SessionProjectionCacheRdb));
      const id = SessionId("titled");
      ctx.sessions.create(id, {
        meta: meta("titled"),
        seed: [...oneTurnLog(), titleEvent("直取标题", 6)],
      });
      const live = ctx.sessions.get(id)!;
      await ctx.sessions.flush(live);
      // 标题随写路径刷新进镜像（不再有同步直读）。
      await cache.write(live);

      const snapshot = cache.cachedSnapshot(live.header, ["title"]);
      expect(snapshot?.values["title"]).toBe("直取标题");
      expect(snapshot?.asOfSeq).toBe(6);
    } finally {
      await fiber.dispose();
    }
  });

  test("extracts titles from current and legacy event shapes", () => {
    expect(titleOfEventData('{"type":"session/title","data":{"title":"当前"}}')).toBe("当前");

    expect(titleOfEventData('{"title":"旧世代","messageSeqs":[1]}')).toBe("旧世代");
    expect(titleOfEventData('{"data":{}}')).toBeUndefined();
    expect(titleOfEventData("not json")).toBeUndefined();
  });
});
