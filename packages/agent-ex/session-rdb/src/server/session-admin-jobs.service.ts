// 长任务的取消注册表：wire 上的取消与请求赛跑，所以先到的取消要记下来。
//
// 一条作业的身份（`jobId`）由调用方给（页面生成）；宿主按它登记一个 `AbortController`，
// `sessionAdmin/cancel` 找得到就 abort、找不到就当「先到一步的取消」记下——下一次带同一 id 的请求
// 一起手就被取消。这样「用户点了取消，请求还没落地」不会变成一次白跑。

// 先到一步的取消最多记这么多条：wire 上的 id 是调用方给的，不清就是一条没人回收的内存增长。
const MAX_PENDING_CANCELS = 64;

/** 一次作业的取消把手：`signal` 交给长任务，`done()` 在作业收口时登记表里删条目。 */
export interface JobCancellation {
  readonly signal: AbortSignal | undefined;
  done(): void;
}

// 它是端点的一个私有字段，不是装配面上的服务：一个端点实例一份登记表，没有别处要用它，
// 也就不占一个服务名（扩展层红线①：没有令牌就不在这一层造）。
export class SessionAdminJobs {
  private readonly live = new Map<string, AbortController>();

  // 先到一步的取消（`Set` 保插入序，溢出时丢最早那条）。
  private readonly early = new Set<string>();

  /**
   * 接一条作业：没有 jobId 就是「不可取消」（老调用方与运维脚本照旧）。
   * @param jobId - 调用方给的作业身份。
   * @returns 这次作业的取消把手。
   */
  begin(jobId: string | undefined): JobCancellation {
    if (jobId === undefined) return { signal: undefined, done: () => {} };
    if (this.early.delete(jobId)) {
      // 取消比请求先到：一起手就该停，所以给一个已经 abort 的信号。
      const controller = new AbortController();
      controller.abort();
      return { signal: controller.signal, done: () => {} };
    }
    const controller = new AbortController();
    this.live.set(jobId, controller);
    return {
      signal: controller.signal,
      done: () => {
        this.live.delete(jobId);
      },
    };
  }

  /**
   * 取消一条作业：在跑就立刻置位，没在跑就记下（下一次带同一 id 的请求一起手即取消）。
   * @param jobId - 作业身份。
   * @returns 记下了（true）；jobId 为空串这种不可能生效的输入给 false。
   */
  cancel(jobId: string): boolean {
    if (jobId === "") return false;
    const live = this.live.get(jobId);
    if (live !== undefined) {
      live.abort();
      return true;
    }
    this.early.add(jobId);
    while (this.early.size > MAX_PENDING_CANCELS) {
      const oldest = this.early.values().next().value;
      if (oldest === undefined) break;
      this.early.delete(oldest);
    }
    return true;
  }
}
