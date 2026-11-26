// 派生：把「回到某条消息继续」变成「从切点派生一条新会话 + 归档父会话」。
//
// 为什么是函数不是契约：它只是 `fork` / `create` + `agents.followup` + `archiveSession` 三个已有能力的
// 三明治，没有第二种实现 —— 为不存在的变化点开抽象是不做的（判据：有没有第二种实现，有才设契约）。
// 为什么住这一层：它只依赖三个**上游**能力（`session/fork`·`create`、`agents.followup`、`archiveSession`），
// 是本包的编辑动作编排 —— 住在消费它的编辑编排同包（`agent-ex`），方向是 agent-ex -> agent，不成环；
// 反过来放在 agent 侧就会出现「agent -> agent-ex」的越界。
import { randomUUID } from "node:crypto";
import type { UserMessage } from "@morlay/dsh-agent/contract";
import { AgentDirectory } from "@morlay/dsh-agent/contract";
import { SessionId } from "@morlay/dsh-session/contract";
import { WorkspaceRegistry } from "@morlay/dsh-workspace";
import type { SessionControllerService } from "@morlay/dsh-conversation/contract";

// 派生要的三件事与一个告警出口（都可由调用方传 undefined：装配里没有对应能力时明确失败/降级）。
// 三个依赖全是上游能力：派生会话（`fork` / `create`）、给会话发输入（`followup`）、归档（`archiveSession`）。
// 没有一档是我们自己的抽象 —— 这层只是把三个原语按顺序编排。
export interface DeriveDeps {
  readonly controller: SessionControllerService | undefined;
  readonly agents: AgentDirectory | undefined;
  readonly workspaces: WorkspaceRegistry | undefined;
  warn(message: string): void;
}

// 一次派生的结果：子会话身份；归档父会话失败时带上标记（派生成功不回滚，见 ADR）。
export interface DeriveResult {
  readonly sessionId: SessionId;
  readonly parentArchiveFailed?: true;
}

// 派生的 agent preset 覆盖。**没有 cwd**：派生固定继承源会话的目录，换目录不属于这个动作
// —— 少一个没人传的参数，就少一条要维护的分支。
export interface DeriveOptions {
  readonly agentPreset?: string;
}

/**
 * 在切点派生一条新会话，把用户输入发进去，然后归档父会话。
 *
 * `atSeq === undefined` 表示**空前缀**（编辑会话的第一条消息）：那条路走上游 `session/create` ——
 * `fork` 的 `atSeq` 是非负 `SessionSeq`，表达不出「复制零条」，省略 `atSeq` 也不等于空前缀（那是「最新已完成前缀」）。
 *
 * 顺序是硬约束：先派生再归档。反过来父会话进 `archivedSessionIds`，上游 `ArchivedSessionGate` 会拦它的
 * model step，派生源就用不了了。归档失败**不回滚**（删子会话要停活会话 + 关写句柄，失败率不低；
 * 回滚失败会留下「子会话已删、父会话仍在、用户以为改完了」）—— 只留痕并回 `parentArchiveFailed`。
 * @param deps - 三个已有能力与告警出口。
 * @param sourceId - 源会话（父会话）。
 * @param atSeq - 精确包含的最后一个保留事件 seq；`undefined` 表示空前缀。
 * @param users - 要发进子会话的用户输入（编辑后的消息 / 重放的用户输入）。
 * @param options - 子会话的 agent preset 覆盖。
 * @returns 子会话身份与归档留痕。
 */
export async function deriveSessionAt(
  deps: DeriveDeps,
  sourceId: SessionId,
  atSeq: number | undefined,
  users: readonly UserMessage[],
  options: DeriveOptions = {},
): Promise<DeriveResult> {
  const preset = options.agentPreset;
  let child: SessionId;
  if (atSeq === undefined) {
    const controller = deps.controller;
    if (controller === undefined) {
      throw new Error(
        "session-derive: 空前缀的派生要上游 session/create，装配里没有 sessionController（provideApiSession() 那一行提供）",
      );
    }
    // 预铸 id：上游 `session/create` 失败**不回滚**已写入的事件行（`AgentLoop.createStoredSession` 的注释：
    // creation failure retains any events already written to the handle），留下一条谁也指不出的空会话。
    // 预铸之后失败时能把这个 id 报出来，至少可清。
    const minted = SessionId(`session-${randomUUID()}`);
    try {
      const created = await controller.create({
        sessionId: minted,
        ...(preset === undefined ? {} : { agentPreset: preset }),
      });
      child = SessionId(String(created.sessionId));
    } catch (error: unknown) {
      deps.warn(
        `session-derive: 空前缀派生失败，可能留下一条空会话（${String(minted)}）：${String(error)}`,
      );
      throw error;
    }
  } else {
    const controller = deps.controller;
    if (controller === undefined) {
      throw new Error(
        "session-derive: 有前缀的派生要上游 session/fork，装配里没有 sessionController（provideApiSession() 那一行提供）",
      );
    }
    const forked = await controller.fork({ sessionId: sourceId, atSeq });
    child = SessionId(String(forked.sessionId));
  }
  const agent = deps.agents?.get(child);
  if (agent === undefined) {
    throw new Error(
      `session-derive: 派生出来的子会话 "${String(child)}" 没有活 agent，无法把输入发进去`,
    );
  }
  for (const user of users) agent.followup(user);
  const workspaces = deps.workspaces;
  if (workspaces === undefined) return { sessionId: child };
  try {
    await workspaces.archiveSession(sourceId);
    return { sessionId: child };
  } catch (error: unknown) {
    deps.warn(
      `session-derive: 派生成功但父会话 "${String(sourceId)}" 归档失败（子会话 "${String(child)}" 已保留）：${String(error)}`,
    );
    return { sessionId: child, parentArchiveFailed: true };
  }
}
