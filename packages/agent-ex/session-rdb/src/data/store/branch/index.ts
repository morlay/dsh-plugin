// 派生状态的失效钩子：投影缓存与 token-meter 的水位是**位置**（不是事件身份），整段日志被换掉之后必须复位。
//
// 谁会用到它：覆盖导入（`admin/import-export`）把一段日志整体换掉之后再喂读路径。
//
// 它**不再有分支原语**：fork 归上游 `session/fork`，撤回/重试是「派生新会话」（`session-rdb` 只剩数据面）。
// 名字里的 Branch 是历史（这条行原来还是分支契约的实现行）；改名要动装配与导出，留作下一次清理。
import { SessionProjectionStore } from "@morlay/dsh-session";
import type { Session } from "@morlay/dsh-session/contract";
import { inject, Injectable, Logger, type Context, type OnInit } from "@morlay/zephyr";
import { resetDerivedState, type DerivedStateResetDeps } from "./reset.ts";

export { liveEventsOf, replaceLiveSessionLog, truncateLiveSession } from "./live-log.ts";

// 派生状态的复位：投影注册表按**契约令牌**取，其余两条按名字在调用时读（读的是上游 private 面 / 晚挂载的服务）。
@Injectable()
export class SessionBranchRdb implements OnInit {
  private readonly projections = inject.optional(SessionProjectionStore);

  private readonly logger = inject(Logger);

  private row: Context | undefined;

  private readonly warned = new Set<string>();

  onInit(ctx: Context): void {
    this.row = ctx;
  }

  // 覆盖导入等整段替换内存 log 的路径用它：投影与 token-meter 的水位跟着新日志重算。
  resetLiveDerivedState(session: Session): void {
    resetDerivedState(session, this.resetDeps());
  }

  // 可选能力按名字在**调用时**读：晚挂载的服务也要看得到。
  // - `tokenMeter`：复位读的是上游 private 字段 `states`（`WeakMap`），任何契约都不覆盖它。
  // - `sessionProjectionCache`：晚挂载，且本包实现是 `implements` 上游契约（令牌不等），复位要用它扩展的 `truncateTo`。
  private lookup<T>(name: string): T | undefined {
    return (this.row as unknown as { get(n: string, s?: boolean): unknown } | undefined)?.get(
      name,
      false,
    ) as T | undefined;
  }

  private resetDeps(): DerivedStateResetDeps {
    return {
      projections: () => this.projections,
      tokenMeter: () => this.lookup("tokenMeter"),
      warnOnce: (key, message) => {
        if (this.warned.has(key)) return;
        this.warned.add(key);
        this.logger.warn(message);
      },
    };
  }
}
