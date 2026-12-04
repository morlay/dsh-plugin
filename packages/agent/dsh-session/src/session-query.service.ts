import SqliteSessionQuerySqliteEngine, {
  type Config as SqliteQueryConfig,
} from "@deepseek-ai/dsh-session-query-sqlite";
import { SessionQuery } from "@morlay/dsh-session/contract";
import { Injectable, inject, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { SessionStore } from "@morlay/dsh-session/contract";
import { SessionProjectionStore } from "@morlay/dsh-session/contract";

/** 默认配置：内存库、不自动打开（装配面用 `configure` 覆盖）。 */
const DEFAULT_CONFIG: SqliteQueryConfig = { path: ":memory:", openAt: "never" };

/**
 * 行配置（清单条目的 `config`：外部形状 —— 缺省值由 `DEFAULT_CONFIG` 给，其余按键读）。
 * @param value - 行配置或缺省值。
 * @returns 本行的配置面。
 * @throws 它不是对象。
 */
function rowConfigOf(value: unknown): SqliteQueryConfig {
  if (!isConfigLike(value)) throw new TypeError("[session] 行配置不是对象");
  return value;
}

/**
 * 判据：值是配置面（`DEFAULT_CONFIG` 与 `configure` 的产物同形）。
 * @param value - 候选值。
 * @returns 能不能当配置用。
 */
function isConfigLike(value: unknown): value is SqliteQueryConfig {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
@Injectable()
export class SessionQuerySqlite extends fromCordis(SessionQuery, SqliteSessionQuerySqliteEngine) {
  sessions = inject(SessionStore);

  /**
   * 上游引擎在 `observeSession` 里用 `ctx.get('sessionProjections')?.snapshot(session)` 算投影快照——
   * **可选**能力（上游 `inject` 不声明它）。所以这里按 optional 注入、随 mount 交出：装了投影行就给到
   * 它的契约面，没装就与上游同语义地缺省（症状对照：看不到它时 `requires a projected Session observation`）。
   */
  sessionProjections = inject.optional(SessionProjectionStore);

  /** 行配置（清单条目的 `config`，`configure` 可覆盖）：基类已接住，缺省用本文件的 `DEFAULT_CONFIG`。 */
  private get rowOptions(): SqliteQueryConfig {
    return rowConfigOf(this.rowConfig ?? DEFAULT_CONFIG);
  }

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, this.rowOptions, {
      sessions: this.sessions,
      ...(this.sessionProjections === undefined
        ? {}
        : { sessionProjections: this.sessionProjections }),
    });
  }
}