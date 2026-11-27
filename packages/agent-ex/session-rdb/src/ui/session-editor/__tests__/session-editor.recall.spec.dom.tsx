// **撤回的全链路**：happy-dom 里真点「编辑」→「撤回并编辑」→ store → 三个上游 remote（空前缀走
// `session/create`，再 `session/prompt` + `workspace/archiveSession`）→ 真会话库。
//
// 判据全部**读库**：父会话一条不动（旧实现会把日志截到边界）、子会话是**全新的空会话**（不含要撤的那条）、
// 重放进去的是草稿。
import { SessionId, type SessionEvent } from "@morlay/dsh-session/contract";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { Remote } from "@morlay/zephyr-app/client";
import { remoteNamespaceOf } from "@morlay/zephyr-app/client/remote";
import { startClient, type Client } from "../../../__tests__/support/e2e-client.ts";
import {
  pendingTextsOf,
  queueOf,
  startHost,
  userTextsOf,
  type Host,
} from "../../../__tests__/support/e2e-host.ts";
import { nodeOf, renderUserMessage } from "../../../__tests__/support/e2e-render.tsx";
import { waitFor } from "../../../__tests__/support/wait.ts";
import { inboxTurnLog, meta, turnLog } from "@morlay/dsh-session/testing";

// 三个闭合回合，每回合 6 条事件（turn/start … turn/end）。
function threeTurnLog() {
  return [...turnLog(0, 1), ...turnLog(6, 2), ...turnLog(12, 3)];
}

// 两个回合的**生产形状**（每回合 8 条，含入队 / 领取两条 splice）：撤回的第二条消息走 `fork`。
function inboxShapedLog() {
  return [...inboxTurnLog(0, 1), ...inboxTurnLog(8, 2)];
}

const seqsOf = (events: readonly { seq: unknown }[]): number[] =>
  events.map((event) => event.seq as number);

interface Inserted {
  readonly content?: readonly { readonly type?: string; readonly text?: string }[];
  readonly source?: { readonly kind?: string; readonly rpcId?: string };
}

function insertedOf(events: readonly { type: string; data: unknown }[]): Inserted[] {
  return events.flatMap((event) =>
    event.type !== "agent/inbox/spliced"
      ? []
      : ((event.data as { inserted?: readonly Inserted[] }).inserted ?? []),
  );
}

const textOf = (message: Inserted | undefined): string =>
  (message?.content ?? []).map((block) => block.text ?? "").join("");

// live 写路径是异步批量：读库前先把所有 live 会话的缓冲排空。
async function flushAll(host: Host): Promise<void> {
  for (const live of host.ctx.sessions.list()) await host.ctx.sessions.flush(live);
}


// 派生出来的那个会话（排除父会话）：id 由服务端铸，只能从库里找。
async function childIdOf(host: Host, parentId: string): Promise<string> {
  const rows = await waitFor(
    async () => {
      await flushAll(host);
      return await host.persistence.list();
    },
    (rows) => rows.some((row) => String(row.header.id) !== parentId),
    "撤回没有在库里落下子会话",
  );
  return String(rows.find((row) => String(row.header.id) !== parentId)?.header.id);
}

async function boot(
  id: string,
  seed: readonly SessionEvent[] = threeTurnLog(),
): Promise<{ host: Host; client: Client }> {
  const host = await startHost({ apiSession: true });
  onTestFinished(() => host.dispose());
  const live = host.ctx.sessions.create(SessionId(id), {
    meta: meta(id, "/work"),
    seed: [...seed],
  });
  await host.ctx.sessions.flush(live);
  const client = await startClient(host.app);
  onTestFinished(() => client.dispose());
  return { host, client };
}

describe("撤回：点编辑 → 撤回并编辑", () => {
  test(
    "父会话一条不动、子会话是全新的空会话、重放的是草稿",
    { timeout: 90_000 },
    async () => {
      const parentId = "recall-target";
      const { host, client } = await boot(parentId);
      const before = await host.eventsOf(parentId);
      // 三轮（seq 0..17）+ 上游补的一条 session/end-seed（seq 18）。
      expect(seqsOf(before)).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
      ]);

      // 基线：派生**之前**父会话的排队区是空的（冷会话没有 inbox，或 inbox 里没有 `next-turn` —— 两者都算空）。
      expect(queueOf(host, parentId) ?? []).toEqual([]);

      // 撤**第一条**消息：它的轮起点就是 seq 0，所以是空前缀（走 create，全新会话）。
      renderUserMessage({ node: nodeOf(before, 2), face: client.store.faceOf(parentId) });
      fireEvent.click(screen.getByLabelText("编辑"));
      fireEvent.click(screen.getByText("撤回并编辑"));

      // ① 子会话在库里。
      const childId = await childIdOf(host, parentId);
      expect(childId).not.toBe(parentId);
      await flushAll(host);
      const child = await host.eventsOf(childId);

      // ② 父会话一条不动：撤回不再就地截断（旧实现会把日志截到第一个回合的 turn/end）。
      expect(seqsOf(await host.eventsOf(parentId))).toEqual(seqsOf(before));

      // ③ **不重放**：原文只回输入框。重放它会让子会话里变成「原文 + 改后」两条。
      expect(insertedOf(child)).toEqual([]);
      // 当前会话已经切到子会话（用户的战场在新会话里）。
      expect(client.composer.opened.at(-1)).toBe(childId);
      // **顺序**：先切到子会话、再归档源会话。反过来 `archiveSession` 会对当前主视图调 `clearMain()`，
      // 用户看到的是「父会话消失 -> 空态 -> 子会话出现」。
      expect(client.composer.trace).toEqual([`open:${childId}`, `archive:${parentId}`]);

      // ④ **派生之后，两个会话的排队区都该空**：撤回的 `replay` 恒为 `[]`，一条 prompt 都不发；
      // 父会话也不再接任何输入。这条判据一次抓住「排队区里有东西」，无论它从哪一路来。
      expect(queueOf(host, parentId) ?? [], "父会话的排队区该空").toEqual([]);
      expect(queueOf(host, childId), "子会话的排队区该空").toEqual([]);

      // 全新会话：空前缀走 `create`，所以**继承 0 条**（父会话那些轮一条都不在）；插入也是 0 条（不重放）。
      // 合成一条：库里 `user/message` 的总数为 0 —— 要撤的那条原文**只在草稿里**，一次都不出现。
      // （这条是 retry 那边「双条判据」的反面：同一套「继承 + 插入」模型，这边两个分量都该是 0。）
      expect(userTextsOf(child), "子会话里一条 user/message 都不该有").toEqual([]);

      // 草稿回填到**子会话**的输入框（与重放的是同一份文本）；父会话那一格一条不动。
      expect(client.composer.drafts).toEqual([{ sessionId: childId, text: "turn 1 input" }]);
      expect(client.composer.drafts.filter((entry) => entry.sessionId === parentId)).toEqual([]);

      // ③ 在子会话里改完发送：子会话里**只有**改后的那条（若 recall 重放了原文，这里会是两条）。
      const session = remoteNamespaceOf(client.app.get(Remote), "session") as {
        prompt(request: {
          requestId: string;
          sessionId: unknown;
          mode: "queue";
          content: readonly unknown[];
        }): Promise<unknown>;
      };
      await session.prompt({
        requestId: "edited-send",
        sessionId: SessionId(childId),
        mode: "queue",
        content: [{ type: "text", text: "改后的内容" }],
      });
      await flushAll(host);
      const afterSend = await host.eventsOf(childId);
      expect(insertedOf(afterSend).map(textOf)).toEqual(["改后的内容"]);

      // 归档失败（装配里没挂 workspace 组）也不报失败：动作仍是生效的。
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );
  test(
    "撤回第二轮（走 fork）：子会话不继承源会话的待发输入",
    { timeout: 90_000 },
    async () => {
      const parentId = "recall-inbox";
      const { host, client } = await boot(parentId, inboxShapedLog());
      const before = await host.eventsOf(parentId);
      // 两轮各 8 条（0..15）+ 上游补的一条 session/end-seed（16）。
      expect(seqsOf(before)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
      // 基线：两条输入都被领取过，源会话的排队区是空的。
      expect(pendingTextsOf(before)).toEqual([]);

      // 撤**第二轮**的消息（seq 12）：它的轮起点是 seq 9，切点 = 8 —— 就是那条**入队**事件本身
      // （`atSeq` 含切点），而**领取**在 `turn/start` 之后的 seq 10。
      renderUserMessage({ node: nodeOf(before, 12), face: client.store.faceOf(parentId) });
      fireEvent.click(screen.getByLabelText("编辑"));
      fireEvent.click(screen.getByText("撤回并编辑"));

      const childId = await childIdOf(host, parentId);
      await flushAll(host);
      const child = await host.eventsOf(childId);

      // ① 判据（本包能判的那一半，且**不依赖活 agent**）：子会话的 inbox 折叠必须空。
      //    入队 / 领取是一对；只继承入队的子会话会**凭空多出一条待发输入** —— 它既显示在
      //    QueueDock 上（输入框上方那条），也会在下一次唤醒时真的发给模型。
      expect(pendingTextsOf(child), "子会话的排队区该空（派生不该继承待发输入）").toEqual([]);
      // 同一个事实的活会话面：fork 出来的子会话是活的，它的 inbox 就是这条折叠。
      expect(queueOf(host, childId) ?? [], "子会话的 inbox.nextTurn 该空").toEqual([]);

      // ② 继承的只有第一轮：要撤的那条**只在草稿里**（重放仍然恒为空）。
      expect(userTextsOf(child)).toEqual(["turn 1 input"]);
      // 不重放：子会话里只有继承来的那一轮，没有第二个 turn/start（重放会新起一轮）。
      expect(child.filter((event) => event.type === "turn/start"), "撤回不重放").toHaveLength(1);

      // ③ 原文回到**子会话**的输入框。
      expect(client.composer.drafts).toEqual([{ sessionId: childId, text: "turn 2 input" }]);

      // ④ 父会话一条不动。
      expect(seqsOf(await host.eventsOf(parentId))).toEqual(seqsOf(before));
      expect(client.composer.opened.at(-1)).toBe(childId);
      // ⑤ 入口与顺序：派生走**客户端面** `sessions.fork`（子会话当场入目录，切过去不跳），
      //    归档落在切之后（否则 `archiveSession` 会清空主视图）。
      expect(client.composer.trace).toEqual([
        `fork:${parentId}@8`,
        `open:${childId}`,
        `archive:${parentId}`,
      ]);
    },
  );
});
