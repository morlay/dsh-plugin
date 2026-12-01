// 配置面的契约：**用户层**一份文档的读写。
//
// 不套上游那套（`SettingsForms` 依赖 cordis loader 的 profile 机制，`SettingsNamespaceView` 里还要
// schema 信封、base/user 分层、密钥脱敏）。本装配只需要「用户改了的配置存在这儿、下次启动读回来」——
// 载体是 `<dataDir>/settings.toml`（TOML 文本，人可读、可手改、diff 得出来）。
//
// **文档里只放差异**：每个命名空间只有相对 `schema 默认 ⊕ 装配层 base` 的差，不是整份生效值；
// 生效值由设置页那侧按「schema 默认 → base → 用户层」三层算（见 `setting-schema.service.ts`）。
import { Injectable } from "@morlay/zephyr";

/**
 * 配置文档：命名空间 → 该命名空间的配置树。
 *
 * 键就是上游的命名空间名（`llm-deepseek` / `llm-pi-ai` …），值是可 JSON 化的任意结构。
 */
export type SettingDocument = Record<string, unknown>;

/** 一个命名空间的视图：`value` 是生效值，`revision` 每次写递增（客户端靠它判断视图旧不旧）。 */
export interface SettingNamespaceView {
  readonly ns: string;
  readonly value: unknown;
  /** 用户层里那一份（只含相对默认层 ⊕ 装配层 base 的差异）；没有就是缺省。 */
  readonly user?: unknown;
  readonly revision: number;
}

/** 配置面：读文档、按命名空间写。 */
@Injectable({ name: "settings" })
export abstract class Setting {
  /**
   * 当前的**用户层**（返回副本，调用方改它不影响落盘）。
   *
   * 每份命名空间里只有相对 `schema 默认 ⊕ 装配层 base` 的差异；生效值 = 那两层再合上它。
   */
  abstract snapshot(): SettingDocument;

  /**
   * 声明一个插件实例的**呈现方式**（`auto: false` = 不自动出现在设置页）。
   *
   * 上游好几个插件在构造/`apply` 里就调 `ctx.settings.configure({ auto: false }, ctx.fiber)`
   * （`agent-default-model` 就是一个）——少了这个方法，它们那条 `ctx.inject(['settings'])`
   * 一旦激活就是 `child.settings.configure is not a function`。
   * @param presentation - 呈现策略。
   * @param owner - 归属实例（上游传 `ctx.fiber`；省略用本服务自己）。
   * @returns 撤销函数。
   */
  abstract configure(presentation: { auto?: boolean }, owner?: object): () => void;

  /**
   * 深合并一个命名空间：`{a:{b:1}}` 与 `{a:{c:2}}` 合并成 `{a:{b:1,c:2}}`。
   * @param ns - 命名空间。
   * @param patch - 要合并进去的键树。
   * @param expectedRevision - 期望的当前 revision；`undefined` 表示不校验，不匹配抛 `settings/conflict`。
   * @returns 写后的命名空间视图。
   */
  abstract update(
    ns: string,
    patch: Record<string, unknown>,
    expectedRevision?: number,
  ): SettingNamespaceView;

  /**
   * 整段覆盖一个命名空间：`{a:{b:1}}` 被 `{a:{c:2}}` 覆盖成 `{a:{c:2}}`。
   * @param ns - 命名空间。
   * @param section - 该命名空间的新值。
   * @param expectedRevision - 同 `update`。
   * @returns 写后的命名空间视图。
   */
  abstract replace(
    ns: string,
    section: Record<string, unknown>,
    expectedRevision?: number,
  ): SettingNamespaceView;
}
