// **重试的全链路**：happy-dom 里真点「重试此回合」→ store → 三个上游 remote（`session/fork` + `session/prompt`
// + `workspace/archiveSession`）→ 真会话库。
//
// 判据全部**读库**：子会话在库里、父会话一条不动（旧实现下这两条必红 —— 那时是就地截断）、
// 重放的那条输入带着自己铸的 requestId 落进子会话。
// 装配里**没挂** workspace 组：所以这一次的归档是真的失败 —— 子会话仍在库里，动作仍报生效（只报不滚）。
import { SessionId, type SessionEvent } from "@morlay/dsh-session/contract";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, test } from "@morlay/session-rdb/testing";
import { onTestFinished } from "vitest";
import { startClient, type Client } from "../../../__tests__/support/e2e-client.ts";
import { queueOf, startHost, userTextsOf, type Host } from "../../../__tests__/support/e2e-host.ts";
import { nodeOf, renderUserMessage } from "../../../__tests__/support/e2e-render.tsx";
import { waitFor } from "../../../__tests__/support/wait.ts";
import { meta, twoTurnLog } from "@morlay/dsh-session/testing";

// 库里的日志是 `SessionEvent`：`seq` 本来就带着品牌类型，直接读即可（不再断言一次）。
const seqsOf = (events: readonly SessionEvent[]): number[] => events.map((event) => event.seq);

// 铸出来的 prompt 去重键：形状是 UUID（每条各自铸一个，不是复用一个常量）。
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

interface Inserted {
  readonly id: string;
  readonly content?: readonly { readonly type?: string; readonly text?: string }[];
  readonly source?: { readonly kind?: string; readonly rpcId?: string };
}

// 库里所有「进过收件箱」的消息（`agent/inbox/spliced` 的 inserted）：重放的那条就在这里。
// 事件按 `type` 收窄之后 `data.inserted` 就是真类型（上游那条事件的载荷），不需要再断言形状。
function insertedOf(events: readonly SessionEvent[]): readonly Inserted[] {
  return events.flatMap((event) =>
    event.type !== "agent/inbox/spliced" ? [] : (event.data.inserted ?? []),
  );
}

const textOf = (message: Inserted | undefined): string =>
  (message?.content ?? []).map((block) => block.text ?? "").join("");

// 把 live 会话的缓冲排空，再从库里读（live 写路径是异步批量，读库前必须先 flush）。
async function flushAll(host: Host): Promise<void> {
  for (const live of host.ctx.sessions.list()) await host.ctx.sessions.flush(live);
}

// 从库里找派生出来的那个会话（排除父会话）：子会话由服务端铸 id。
async function childIdOf(host: Host, parentId: string): Promise<string> {
  const listed = await waitFor(
    async () => {
      await flushAll(host);
      return await host.persistence.list();
    },
    (current) => current.some((row) => String(row.header.id) !== parentId),
    "重试没有在库里落下子会话",
  );
  return String(listed.find((row) => String(row.header.id) !== parentId)?.header.id);
}

async function boot(id: string): Promise<{ host: Host; client: Client }> {
  const host = await startHost({ apiSession: true });
  onTestFinished(() => host.dispose());
  const live = host.ctx.sessions.create(SessionId(id), {
    meta: meta(id, "/work"),
    seed: twoTurnLog(),
  });
  await host.ctx.sessions.flush(live);
  const client = await startClient(host.app);
  onTestFinished(() => client.dispose());
  return { host, client };
}

describe("重试：点重试 → 派生新会话、重放该轮输入、父会话一条不动", () => {
  test(
    "子会话在库里、父会话事件条数不变、重放的那条输入带着自己的 requestId",
    { timeout: 90_000 },
    async () => {
      const parentId = "retry-target";
      const { host, client } = await boot(parentId);
      // 归属前提：父会话先在一个工作区里（侧栏的分组按这个工作区的 `sessionIds` 渲染）。
      const workspace = await host.workspaces.create("/work");
      await workspace.attachSession(SessionId(parentId));
      const before = await host.eventsOf(parentId);
      // 两个闭合回合（seq 0..11）+ 上游在种子之后补的一条 `session/end-seed`（seq 12）。
      // 第二轮的 user 消息在 seq 8，该轮的 turn/start 在 seq 6。
      expect(seqsOf(before)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

      renderUserMessage({ node: nodeOf(before, 8), face: client.store.faceOf(parentId) });
      fireEvent.click(screen.getByLabelText("重试此回合"));
      fireEvent.click(screen.getByText("确认重试"));

      // ① 子会话在库里（读库断言，不是「不抛算过」）。
      const childId = await childIdOf(host, parentId);
      expect(childId).not.toBe(parentId);
      const child = await host.eventsOf(childId);

      // ①' 归属：派生出的子会话跟着父会话进同一组（不是「未分组」）。
      const groupOf = (id: string): string | undefined =>
        host.workspaces.rows.find((row) => row.sessionIds.map(String).includes(id))?.id;
      expect(groupOf(parentId), "父会话应在 /work 那一组").toBe(String(workspace.id));
      expect(groupOf(childId), "派生的子会话必须与父会话同组").toBe(groupOf(parentId));

      // ② 父会话一条不动：没有截断（旧实现会把第二个回合整段裁掉）。
      expect(seqsOf(await host.eventsOf(parentId))).toEqual(seqsOf(before));

      // ③ 重放的是该轮的用户输入，且它带着**自己铸的** requestId（去重键不是常量）。
      const replayed = insertedOf(child);
      expect(replayed.map(textOf)).toEqual(["second turn"]);
      expect(replayed[0]?.source?.kind).toBe("user");
      expect(replayed[0]?.source?.rpcId).toMatch(UUID);

      // ⑤ 派生 = **继承前缀 + 插入**，而「被操作的那条」既是前缀的边界、又是插入的内容 ——
      // 所以「双条」是这个模型最自然的 bug：边界算错一格就成「继承里有一条 + 再插进来一条」。
      // 判据一律从**日志自身**取段（不写死下标），这样切点算错时每条断言都会跟着动：
      //   继承段 = `session/end-seed` 之前的所有事件（派生时先复制前缀、再补合成闭合）。
      const seedAt = child.findIndex((event) => event.type === "session/end-seed");
      const cut = 5; // turnStartSeq 6 -> atSeq = 5（含切点）-> 继承 seq 0..5 共 6 条
      expect(seedAt, "继承条数 = 切点 + 1（不多不少）").toBe(cut + 1);
      expect(child.slice(0, seedAt), "继承段与父会话逐条相同").toEqual(before.slice(0, seedAt));
      const userTexts = [...userTextsOf(child.slice(0, seedAt)), ...insertedOf(child).map(textOf)];
      expect(userTexts, "库里 user/message 的总数 = 继承 1 条 + 重放 1 条").toEqual([
        "turn 1 input",
        "second turn",
      ]);
      expect(
        userTexts.filter((text) => text === "second turn"),
        "被重放那条只出现一次（双条判据）",
      ).toHaveLength(1);

      // ④ 排队区与「输入没丢」是两件事，对照着判：重试那条 prompt 是 `mode: "queue"` 发的，
      // 但**空队列不等于丢了输入** —— 它在日志里（③），只是已经被这一轮消费掉了（`next-turn` 里不再挂着）。
      expect(queueOf(host, childId), "子会话的排队区该空（那条 prompt 已被消费）").toEqual([]);
      expect(replayed, "对照：输入在日志里，不是被排队区吃掉了").not.toHaveLength(0);

      // 归档真的失败了（装配里没挂 workspace 组），但动作仍报生效：行上没有失败提示。
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );
});
