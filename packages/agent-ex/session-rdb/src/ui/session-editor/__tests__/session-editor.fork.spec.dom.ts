// **分叉的全链路**：动作面 `SessionEditorFace.fork(atSeq)` → 真 wire（`sessionEditor/fork`）→ 真分支行 → 真会话库。
//
// 为什么不经 DOM：分叉的**入口不在用户消息的动作行**上（那是编辑/重试的位置），它在回合末尾那处
// （上游 `TurnTailNodeView` 的 `onBranch`）。本 spec 判的是**分支语义**，所以从动作面直接触发，
// 不依赖某个视图的按钮形状。
//
// 判据全部**读库**：子会话只继承存活前缀、父会话一条不动、两边日志都 balanced（各自能被 token-meter 重放）。
import { Session } from "@morlay/dsh-session";
import { SessionId } from "@morlay/dsh-session/contract";
import type { SessionEvent } from "@morlay/dsh-session/contract";
import { TokenMeter } from "@morlay/dsh-session/server";
import { balanceRewindPrefix } from "@morlay/session-rdb/endpoint";
import { Remote } from "@morlay/zephyr-app/client";
import { remoteMethodOf } from "@morlay/zephyr-app/client/remote";
import { isRemoteResultWire } from "@morlay/session-rdb/testing";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { startClient } from "../../../__tests__/support/e2e-client.ts";
import { startHost } from "../../../__tests__/support/e2e-host.ts";
import { waitFor } from "../../../__tests__/support/wait.ts";
import { meta, turnLog } from "@morlay/dsh-session/testing";

function threeTurnLog() {
  return [...turnLog(0, 1), ...turnLog(6, 2), ...turnLog(12, 3)];
}

// 库里的日志是 `SessionEvent`：`seq` 本来就带着品牌类型，直接读即可（不再断言一次）。
const seqsOf = (events: readonly SessionEvent[]): number[] => events.map((event) => event.seq);

// 配平判据：保留前缀里没有悬空的 step/start（否则紧接着追加 step/start 会报错）。
function balanced(events: Parameters<typeof balanceRewindPrefix>[0]): boolean {
  return balanceRewindPrefix(events).length === events.length;
}

// 能被 token-meter 重放：按存储坐标重建一份日志再折一遍，不该抛。
// 一个装配只装一份 meter（同一服务名注册两次会抛）。
function replays(meter: TokenMeter, id: string, events: readonly SessionEvent[]): void {
  expect(() => meter.measure(Session.create(SessionId(id), [...events]))).not.toThrow();
}

describe("分叉：从某条消息 fork", () => {
  test("子会话只继承存活前缀、父会话不动、两边日志 balanced", { timeout: 90_000 }, async () => {
    const host = await startHost({ apiSession: true });
    onTestFinished(() => host.dispose());
    const id = "fork-parent";
    const live = host.ctx.sessions.create(SessionId(id), {
      meta: meta(id, "/work"),
      seed: threeTurnLog(),
    });
    await host.ctx.sessions.flush(live);
    const client = await startClient(host.app);
    onTestFinished(() => client.dispose());

    const before = await host.eventsOf(id);
    // 三个闭合回合（seq 0..17）+ 上游在种子之后补的 `session/end-seed`（seq 18）。
    expect(seqsOf(before)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
    ]);

    // **先观测面在不在**（不改生产代码）：分叉直连上游 `session/fork`，面没挂就无从下手。
    const remote = client.app.get(Remote);
    expect(
      () => remoteMethodOf(remote, "session", "fork"),
      "`remote.session` 没挂上：`SessionEndpointClient` 的 `$mount` 没把上游 descriptor 发布出来",
    ).not.toThrow();

    // **先夹逼「为什么被拒」**：直接调上游 `session/fork`，把 `ok/error` 原样断言出来。
    // 方法从动态面上按名字取（`remoteMethodOf`：缺了当场抛，报错点就在这里），返回值按 wire 结果判形状
    // （`isRemoteResultWire`）——都不需要把 `Record<string, unknown>` 断言成一个手写的面。
    const fork = remoteMethodOf(remote, "session", "fork");
    const outcome: unknown = await fork({ sessionId: SessionId(id), atSeq: 8 });
    expect(isRemoteResultWire(outcome), `上游 session/fork 的原样结果：${JSON.stringify(outcome)}`).toBe(true);
    expect(outcome, `上游 session/fork 的原样结果：${JSON.stringify(outcome)}`).toMatchObject({
      ok: true,
    });

    // 从第二个回合的边界分叉：直接调动作面（真 wire），不经 DOM。
    // 返回值是判据：`false` = mutate 把失败吞成了「没生效」（面在、wire 或语义不对）。
    expect(await client.store.faceOf(id).fork(8), "fork 动作必须报「已生效」").toBe(true);

    // 新会话由服务端铸 id：从库里找出来（排除父会话）。
    const childId = await waitFor(
      () => host.persistence.list(),
      (rows) => rows.some((row) => String(row.header.id) !== id),
      "分叉没有在库里落下子会话",
    ).then((rows) => String(rows.find((row) => String(row.header.id) !== id)?.header.id));
    expect(childId).not.toBe(id);

    // 上游 fork 的子会话是**活**会话：seed 的落库走 live 写路径（异步批量），判库前要先 flush。
    const childLive = host.ctx.sessions.get(SessionId(childId));
    expect(childLive, "fork 出来的子会话应该是活会话").toBeDefined();
    await host.ctx.sessions.flush(childLive!);

    // ① 子会话继承的是**精确切点之前的那一段**（上游 `session/fork` 的 atSeq = 精确包含，不吸附）。
    //    判据不认条数：认「0..atSeq 与父会话逐条相同」+「之后是合成的分支闭合事件」，
    //    这样上游换 seed 构造时判据仍指向正确的东西。
    const child = await host.eventsOf(childId);
    const cut = 8;
    expect(child.slice(0, cut + 1), "切点及之前的每一条都要与父会话逐条相同").toEqual(
      before.slice(0, cut + 1),
    );
    // 紧随其后的一条是上游的继承标记：`session/end-seed`，`inherited: true`。
    const marker = child[cut + 1];
    expect(marker?.type, "切点之后先落一条继承标记").toBe("session/end-seed");
    // 按 `type` 收窄之后 `data.inherited` 就是那条事件的真类型（`inherited?: true`）。
    expect(marker?.type === "session/end-seed" ? marker.data.inherited : undefined).toBe(true);
    // 再往后只允许合成闭合事件（切点落在开着的轮里时上游要把它闭上），且 seq 连续。
    const closers = child.slice(cut + 2);
    expect(
      closers.map((event) => event.type),
      "切点之后的其余事件只能是合成的轮内闭合",
    ).toEqual(closers.map(() => expect.stringMatching(/^(step\/end|turn\/end|tool\/result)$/u)));
    expect(seqsOf(child), "子会话的 seq 必须从 0 连续").toEqual(
      Array.from({ length: child.length }, (_value, index) => index),
    );
    const childHeader = await host.headerOf(childId);
    expect(childHeader?.isSeeded).toBe(true);
    // 上游不往 header 里写父引用（`meta` 只有 cwd / isSeeded / agentPreset）：切点只落成
    // 「继承前缀长度」。所以血缘这条在库里读 `inheritedEventCount`，不是 `parentSession`。
    const loaded = await host.persistence.load(childId);
    expect(loaded.inheritedEventCount, "继承前缀长度 = 切点 + 1").toBe(cut + 1);
    expect(childHeader?.parentSession, "上游 fork 不写 header 父引用").toBeUndefined();

    // ② 父会话一条不动。
    const parent = await host.eventsOf(id);
    expect(seqsOf(parent)).toEqual(seqsOf(before));

    // ③ 两边都 balanced，且各自的日志能被 token-meter 重放。
    expect(balanced(parent)).toBe(true);
    expect(balanced(child)).toBe(true);
    const meter = new TokenMeter(host.ctx);
    replays(meter, id, parent);
    replays(meter, childId, child);
  });
});
