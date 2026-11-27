// 派生状态的失效钩子：投影单元的 cell 缓存与 token-meter 的折叠水位都是**位置**（不是事件身份），
// 整段日志被换掉之后必须复位——否则重放的事件会被当成已处理（`/compact` 才会在「奇怪的时机」报
// `step/end at seq N has no matching step/start event`）。
//
// 谁会用到它：覆盖导入（`admin/import-export`）与整段重写——它们把一段日志整体换掉之后再喂读路径。
//
// 这里**没有分支原语**：fork 归上游 `session/fork`，撤回/重试是「派生新会话」（本包只剩数据面）。
// 这一行原来叫 `SessionBranchRdb`、目录叫 `data/store/branch/`（那时它还是分支契约的实现行）；
// 现在它只做一件事，所以按职责改名，目录也并进这个文件。
import { SessionProjectionStore } from "@morlay/dsh-session";
import type { Session } from "@morlay/dsh-session/contract";
import { inject, Injectable, Logger, type Context, type OnInit } from "@morlay/zephyr";

// 内存 log 的原语（快照 / 截断 / 整段替换）住在同一面的 `live-log.ts`，从这里转出：它们是同一件事
// （「换掉内存里那份日志」），调用方不该认识两个模块名。
export { liveEventsOf, replaceLiveSessionLog, truncateLiveSession } from "./live-log.ts";

// 派生状态的复位：投影注册表按**契约令牌**取，其余两条按名字在调用时读（读的是上游 private 面 / 晚挂载的服务）。
@Injectable()
export class SessionDerivedStateRdb implements OnInit {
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

// 复位要的两处上游缓存：都是按 `Session` 对象记的 `WeakMap`，所以「失效」就是 `delete(session)`。
interface ProjectionRegistryLike {
  registrations?: Map<string, { cells: WeakMap<object, unknown> }>;
}

interface TokenMeterLike {
  states?: WeakMap<object, unknown>;
}

/**
 * 复位要用到的会话面：只有身份。
 *
 * 两份缓存都按对象身份记（WeakMap），复位就是按同一个对象 delete；`id` 只进告警文案，不查表。
 * 收窄到这个面而不是整个 Session：调用方（含判据）不必伪造一个完整会话。
 */
export interface DerivedStateSession {
  readonly id: string;
}

export interface DerivedStateResetDeps {
  projections(): unknown;
  tokenMeter(): unknown;
  warnOnce(key: string, message: string): void;
}

/**
 * 按会话丢掉上游的两份位置缓存（投影 cell 与 token-meter 折叠水位）。
 *
 * 形状对不上（上游改了 private 字段）就走 `warnOnce`：每个插件实例、每种键只告警一次——
 * 它是哨兵，先出告警再出症状，而不是静默失灵。
 * @param session - 被整段替换过日志的会话。
 * @param deps - 两处缓存的取法与告警面。
 */
export function resetDerivedState(session: DerivedStateSession, deps: DerivedStateResetDeps): void {
  resetProjectionCells(session, deps);
  resetTokenMeterFold(session, deps);
}

function resetProjectionCells(session: DerivedStateSession, deps: DerivedStateResetDeps): void {
  const registry = deps.projections() as ProjectionRegistryLike | undefined;
  const registrations = registry?.registrations;
  if (!(registrations instanceof Map)) {
    deps.warnOnce(
      "sessionProjections.registrations",
      `session-rdb: sessionProjections.registrations is not a Map (upstream field shape changed); rewind leaves the projection cell caches of "${session.id}" stale, so replayed events can be skipped`,
    );
    return;
  }
  for (const registration of registrations.values()) {
    const cells = registration?.cells;
    if (!(cells instanceof WeakMap)) {
      deps.warnOnce(
        "sessionProjections.cells",
        `session-rdb: sessionProjections registration cells are not a WeakMap (upstream field shape changed); rewind leaves the projection cell caches of "${session.id}" stale`,
      );
      continue;
    }
    cells.delete(session);
  }
}

function resetTokenMeterFold(session: DerivedStateSession, deps: DerivedStateResetDeps): void {
  const meter = deps.tokenMeter() as TokenMeterLike | undefined;
  if (meter === undefined) {
    deps.warnOnce(
      "tokenMeter",
      `session-rdb: tokenMeter is not mounted; after rewind the token-meter fold watermark of "${session.id}" may stay stale, so compaction can report "step/end ... has no matching step/start event"`,
    );
    return;
  }
  const states = meter.states;
  if (!(states instanceof WeakMap)) {
    deps.warnOnce(
      "tokenMeter.states",
      `session-rdb: tokenMeter.states is not a WeakMap (upstream field shape changed); after rewind the token-meter fold watermark of "${session.id}" may stay stale`,
    );
    return;
  }
  states.delete(session);
}
