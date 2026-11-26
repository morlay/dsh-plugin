// `SessionBranching` 的**内存实现**（测试支撑面）：真语义，只把「库」换成数组。
//
// 为什么在家在这里：`SessionBranching` 是**本包的契约**，它的测试面归契约的包；消费方
// （`@morlay/dsh-workspace` 的跨工作区复制编排）只是用它，不该在自己的 `__tests__` 里造一份。
// 与「短路替身」的区别：它逐条兑现契约行为（派生记账、子会话身份、补偿删除记账、失败可注入），
// 所以编排被测时看到的是**真语义**；sqlite 那一份（`SessionBranchingRdb`）由 `session-rdb` 的集成判据覆盖。
import { Injectable } from "@morlay/zephyr";
import { SessionId } from "../contract/session.contract.ts";
import {
  SessionBranching,
  type SessionFork,
  type SessionForkOptions,
} from "../contract/session-branching.contract.ts";

/** 一次派生（用例断言「派生了什么」用）。 */
export interface InMemoryFork {
  /** 源会话。 */
  readonly source: string;
  /** 子会话的 cwd（没给就没有这个键）。 */
  readonly cwd?: string;
}

@Injectable()
export class SessionBranchingInMemory extends SessionBranching {
  /** 派生的账目（按顺序）。 */
  readonly forks: InMemoryFork[] = [];

  /** 被撤掉的子会话（按顺序）。 */
  readonly discarded: string[] = [];

  /** 补偿删除自己失败的那种情况（真实例里是「库里删不掉」）。 */
  discardError: Error | undefined;

  /**
   * 派生一条子会话：记一笔账，铸一个可预期的身份，给出撤销入口。
   * @param sourceId - 源会话。
   * @param options - 子会话的目录覆盖。
   * @returns 子会话身份与它的撤销入口。
   */
  async fork(sourceId: SessionId, options?: SessionForkOptions): Promise<SessionFork> {
    this.forks.push({
      source: String(sourceId),
      ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    });
    const child = SessionId(`child-${String(this.forks.length)}`);
    return {
      sessionId: child,
      discard: async (): Promise<void> => {
        this.discarded.push(String(child));
        if (this.discardError !== undefined) throw this.discardError;
      },
    };
  }
}
