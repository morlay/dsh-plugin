// 为什么留在根 `__tests__/`：多会话在同一 live 存储上并发（冷路径复核），接缝在实例与存储之间，不属于任何单个面。

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";

import { SessionId } from "@morlay/dsh-session/contract";
import type { Session } from "@morlay/dsh-session";
import { createMessage } from "@morlay/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionPersistenceRdb } from "@morlay/session-rdb";
import { createCtx, mountOnto, type MountedContext as Context } from "./support/base.ts";

function rdb(ctx: Context): SessionPersistenceRdb {
  return ctx.sessionPersistence;
}

async function freshDbPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "dsh-rdb-multi-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  return join(dir, "sessions.db");
}

async function mount(path: string): Promise<{ ctx: Context; dispose: () => Promise<void> }> {
  const ctx = createCtx();
  // 这条文件量的是「两个实例共用一个库文件时的落库一致」：投影检查点的自动写会把落库提前到每个
  // tick，跨实例抢写锁，把判据变成缓存的写放大。缓存不参与这里的断言。
  const fiber = await mountOnto(ctx, { config: { type: "sqlite", path }, projectionCache: false });
  return { ctx: fiber.ctx, dispose: () => fiber.dispose() };
}

function appendTurn(s: Session, round: number): void {
  void round;
  s.append("turn/start", { turn: 1 });
  s.append(
    "user/message",
    createUserMessage({
      content: [{ type: "text", text: "hi" }],
      source: { kind: "user" },
    }),
    { surfaceOp: "append" },
  );
  s.append("step/start", { turn: 1, step: 1 });
  s.append(
    "assistant/message",
    {
      turn: 1,
      step: 1,
      message: createMessage({
        role: "assistant",
        content: [],
        source: { kind: "model", provider: "mock", model: "mock" },
      }),
      stream: [],
    },
    { surfaceOp: "append" },
  );
  s.append("step/end", { turn: 1, step: 1 });
  s.append("turn/end", { turn: 1, reason: { kind: "completed" } });
}

describe("multi-session repro (cold-path verification)", () => {
  // 注意：这条用例在**全量并行**跑时偶发超时（多会话并发追加 + 冷读），单跑与串行全量都绿。
  // 那是并发超时抖动，**不是断言问题**：红了先看是不是被别的包抢了 CPU/IO，别当 flake 直接重跑到绿——
  // 真出现「日志不 dense」才是这条要抓的缺陷。
  test("many live sessions append concurrently, then each reloads dense-intact", async () => {
    const path = await freshDbPath();
    const b = await mount(path);
    const N = 12;
    const sessions: Session[] = [];
    for (let i = 0; i < N; i++) sessions.push(b.ctx.sessions.create(SessionId(`live-${i}`)));

    for (let round = 0; round < 2; round++) {
      for (const s of sessions) appendTurn(s, round);
      await Promise.all(sessions.map((s) => b.ctx.sessions.flush(s)));
    }
    await b.dispose();

    const b2 = await mount(path);
    for (let i = 0; i < N; i++) {
      const loaded = await rdb(b2.ctx).load(SessionId(`live-${i}`));
      const seqs = loaded.events.map((e) => e.seq);
      expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, k) => k));
      expect(seqs.length).toBe(12);
    }
    await b2.dispose();
  });

  // 两个实例共用一条串行队列 + 磁盘 fsync：默认 5s 在慢机器上会偶发超时。
  test(
    "two backend instances share one file and append different sessions concurrently",
    { timeout: 20_000 },
    async () => {
      const path = await freshDbPath();
      const b1 = await mount(path);
      const b2 = await mount(path);
      const s1 = b1.ctx.sessions.create(SessionId("inst-1"));
      const s2 = b2.ctx.sessions.create(SessionId("inst-2"));
      appendTurn(s1, 0);
      appendTurn(s2, 0);

      await Promise.all([b1.ctx.sessions.flush(s1), b2.ctx.sessions.flush(s2)]);
      await Promise.all([b1.dispose(), b2.dispose()]);

      const b3 = await mount(path);
      const l1 = await rdb(b3.ctx).load(SessionId("inst-1"));
      const l2 = await rdb(b3.ctx).load(SessionId("inst-2"));
      expect(l1.events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(l2.events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5]);
      await b3.dispose();
    },
  );

  test("concurrent appends to MANY sessions on ONE live store never interleave parent chains", async () => {
    const path = await freshDbPath();
    const b = await mount(path);
    const N = 20;
    const sessions: Session[] = [];
    for (let i = 0; i < N; i++) sessions.push(b.ctx.sessions.create(SessionId(`p-${i}`)));

    for (const s of sessions) appendTurn(s, 0);
    await Promise.all(sessions.map((s) => b.ctx.sessions.flush(s)));
    await b.dispose();

    const b2 = await mount(path);
    for (let i = 0; i < N; i++) {
      const loaded = await rdb(b2.ctx).load(SessionId(`p-${i}`));
      expect(loaded.events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5]);
    }
    await b2.dispose();
  });

  test("append + load racing on one id stays consistent (cold path)", async () => {
    const path = await freshDbPath();
    const b = await mount(path);
    const s = b.ctx.sessions.create(SessionId("race"));

    for (let k = 0; k < 4; k++) {
      appendTurn(s, k);
      await b.ctx.sessions.flush(s);
      await rdb(b.ctx).load(SessionId("race"));
    }
    await b.dispose();

    const b2 = await mount(path);
    const final = await rdb(b2.ctx).load(SessionId("race"));
    expect(final.events.map((e) => e.seq)).toEqual(
      Array.from({ length: final.events.length }, (_, k) => k),
    );
    await b2.dispose();
  });

  test("subagent-style: MANY parallel fork children (seeded, delta-heavy) persist dense-intact", async () => {
    const path = await freshDbPath();
    const b = await mount(path);

    const parent = b.ctx.sessions.create(SessionId("parent"));
    appendTurn(parent, 0);
    await b.ctx.sessions.flush(parent);

    const N = 8;
    const children = Array.from({ length: N }, (_, i) =>
      b.ctx.sessions.fork(parent, undefined, SessionId(`child-${i}`)),
    );

    for (const c of children) appendTurn(c, 0);
    await Promise.all(children.map((c) => b.ctx.sessions.flush(c)));
    await b.dispose();

    const b2 = await mount(path);
    for (let i = 0; i < N; i++) {
      const loaded = await rdb(b2.ctx).load(SessionId(`child-${i}`));
      const seqs = loaded.events.map((e) => e.seq);

      expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, k) => k));
      expect(seqs.length).toBe(13);
    }
    await b2.dispose();
  });

  test("subagent-style: parallel children + parent all append interleaved, then all reload intact", async () => {
    const path = await freshDbPath();
    const b = await mount(path);
    const parent = b.ctx.sessions.create(SessionId("parent-2"));
    const N = 6;
    const children = Array.from({ length: N }, (_, i) =>
      b.ctx.sessions.create(SessionId(`sib-${i}`)),
    );

    appendTurn(parent, 0);
    for (const c of children) appendTurn(c, 0);
    await Promise.all([
      b.ctx.sessions.flush(parent),
      ...children.map((c) => b.ctx.sessions.flush(c)),
    ]);
    appendTurn(parent, 1);
    for (const c of children) appendTurn(c, 1);
    await Promise.all([
      b.ctx.sessions.flush(parent),
      ...children.map((c) => b.ctx.sessions.flush(c)),
    ]);
    await b.dispose();

    const b2 = await mount(path);
    const parentLoaded = await rdb(b2.ctx).load(SessionId("parent-2"));
    expect(parentLoaded.events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    for (let i = 0; i < N; i++) {
      const loaded = await rdb(b2.ctx).load(SessionId(`sib-${i}`));
      expect(loaded.events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    }
    await b2.dispose();
  });
});
