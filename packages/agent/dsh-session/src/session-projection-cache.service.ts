import SessionProjectionCacheService, {
  type Config as SessionProjectionCacheConfig,
} from "@deepseek-ai/dsh-session-projection-cache";
import { Injectable, inject, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { StorageDomain } from "@morlay/dsh-storage";
import { SessionStore } from "@morlay/dsh-session/contract";
import { SessionProjectionStore } from "@morlay/dsh-session/contract";
import { SessionProjectionCache } from "@morlay/dsh-session/contract";

/** 默认配置：每 200 个事件或 5s 写一次（装配面用 `configure` 覆盖）。 */
const DEFAULT_CONFIG: SessionProjectionCacheConfig = {
  writeEveryEvents: 200,
  writeIntervalMs: 5000,
};

// 上游实现（一份 per-record KV + 写穿 checkpoint）。
/**
 * 行配置（清单条目的 `config`：外部形状 —— 缺省值由 `DEFAULT_CONFIG` 给，其余按键读）。
 * @param value - 行配置或缺省值。
 * @returns 本行的配置面。
 * @throws 它不是对象。
 */
function rowConfigOf(value: unknown): SessionProjectionCacheConfig {
  if (!isConfigLike(value)) throw new TypeError("[session] 行配置不是对象");
  return value;
}

/**
 * 判据：值是配置面（`DEFAULT_CONFIG` 与 `configure` 的产物同形）。
 * @param value - 候选值。
 * @returns 能不能当配置用。
 */
function isConfigLike(value: unknown): value is SessionProjectionCacheConfig {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
@Injectable()
export class SessionProjectionCacheDefault extends fromCordis(
  SessionProjectionCache,
  SessionProjectionCacheService,
) {
  storageDomain = inject(StorageDomain);

  sessionProjections = inject(SessionProjectionStore);

  sessions = inject(SessionStore);

  /** 行配置（清单条目的 `config`，`configure` 可覆盖）：基类已接住，缺省用本文件的 `DEFAULT_CONFIG`。 */
  private get rowOptions(): SessionProjectionCacheConfig {
    return rowConfigOf(this.rowConfig ?? DEFAULT_CONFIG);
  }

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, this.rowOptions, {
      storageDomain: this.storageDomain,
      sessionProjections: this.sessionProjections,
      sessions: this.sessions,
    });
  }
}