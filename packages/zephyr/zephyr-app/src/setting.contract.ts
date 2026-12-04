// 配置面的契约：**上游 `SettingsForms` 的投影** + 我们自己的一个整份文档读口。
//
// 上游插件按名字读它（`ctx.get("settings")` 或 `ctx.settings`），所以成员的**名字与签名**都要能放进上游那个位置；
// 缺一个不是「少一个能力」，是那条上游行在运行期读到 `undefined`。文件尾的两条守卫把这件事变成编译期判据。
//
// 载体是 `<dataDir>/settings.toml`（TOML 文本，人可读、可手改、diff 得出来）。**文档里只放差异**：每个命名空间只有
// 相对 `schema 默认 ⊕ 装配层 base` 的差，不是整份生效值（生效值由 `describe` 那侧按三层算）。
import type {
  SettingsDescribeOptions,
  SettingsDescriptor,
  SettingsForms,
  SettingsPathOp,
} from "@deepseek-ai/dsh-settings/src/index.ts";
import type { SettingsNamespace } from "@deepseek-ai/dsh-settings/src/types.ts";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "./contract-coverage.ts";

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

/** 配置面（上游 `SettingsForms` 的投影）。 */
@Injectable({ name: "settings" })
export abstract class Setting {
  /**
   * 上游成员：当前 profile 接不接受表单编辑（`false` 时设置页的写控件全禁用）。
   */
  abstract get writable(): boolean;

  /**
   * 上游成员：本地配置文档的路径（上游给的是 cordis profile patch；我们是 `settings.toml`）。
   */
  abstract get documentPath(): string;

  /**
   * 上游成员：准备本地编辑并回路径（上游用 cordis `configEditor`；我们只是确认文件可写并回同一个路径）。
   * @returns 配置文档的路径。
   */
  abstract prepareDocument(): Promise<string>;

  /**
   * 当前的**用户层**（返回副本，调用方改它不影响落盘）。**这是我们多出来的读口**：上游没有它，
   * 上游的等价物是 `describe()` 的 `user` 字段（那一份已脱敏，落盘要的是明文）。
   * @returns 用户层文档。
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
   *
   * 返回 `void` 与上游一致：写完要视图就读 `describe()`，不靠返回值（否则签名放不进上游那个位置）。
   * @param ns - 命名空间。
   * @param patch - 要合并进去的键树。
   * @param expectedRevision - 期望的当前 revision；`undefined` 表示不校验，不匹配抛 `settings/conflict`。
   * @returns 写完即 resolve。
   */
  abstract update(ns: SettingsNamespace, patch: object, expectedRevision?: number): Promise<void>;

  /**
   * 整段覆盖一个命名空间：`{a:{b:1}}` 被 `{a:{c:2}}` 覆盖成 `{a:{c:2}}`。
   * @param ns - 命名空间。
   * @param section - 该命名空间的新值。
   * @param expectedRevision - 同 `update`。
   * @returns 写完即 resolve。
   */
  abstract replace(
    ns: SettingsNamespace,
    section: object,
    expectedRevision?: number,
  ): Promise<void>;

  /**
   * 按路径改一个命名空间（`set` 写到路径、`unset` 删掉；空路径指向该段根）。
   * @param ns - 命名空间。
   * @param ops - 路径操作序列。
   * @param expectedRevision - 同 `update`。
   * @returns 写完即 resolve。
   */
  abstract mutate(
    ns: SettingsNamespace,
    ops: readonly SettingsPathOp[],
    expectedRevision?: number,
  ): Promise<void>;

  /**
   * 列出各命名空间的描述（上游 `SettingsForms.describe` 的投影）。
   *
   * **为什么必须有**：上游插件按名字读它——上游 timeline 的 `uiLanguage` getter 就是
   * `ctx.get("settings")?.describe({ redactSecrets: true }).find(item => item.ns === "locale")`。
   * 少了这个方法不是「少一个能力」，是那条上游行在运行期读到 `undefined`（`describe is not a function`），
   * 整个 turn 直接失败。
   * @param options - 是否抹掉密钥字段。
   * @returns 每个命名空间一条（`value` 是生效值：schema 默认 ⊕ 装配层 ⊕ 用户层）。
   */
  abstract describe(options?: SettingsDescribeOptions): SettingsDescriptor[];
}

/**
 * 契约对上游的那一面：**去掉 `snapshot`**。
 *
 * `snapshot` 是我们多出来的整份文档读口（端点、`@Setting` 装饰器、`dsh-permission` 在用），上游 `SettingsForms`
 * 没有它。按框架层红线④，多出来的能力该另立契约；这条豁免是**已知债**，见
 * `../.agents/debts/20261201-settings服务面缺四个上游成员.md`，摘掉的名字一改即红。
 */
type SettingFace = Omit<Setting, "snapshot">;

/**
 * 覆盖守卫（上游有、我们缺）：`SettingsForms` 的成员一个都不能少，同名成员的值要能放进上游那个位置。
 */
export type SettingCovered = AssertTrue<AssertCoveredStrict<SettingsForms, SettingFace>>;

/**
 * 反方向守卫（我们多、上游没有）：`snapshot` 已在 {@link SettingFace} 里摘掉；另外 `configure` 的 `owner`
 * 我们按 `object` 收（上游是 `Fiber`）——参数宽一档是有意的，本层不持有 cordis 的 `Fiber` 类型面。
 */
export type SettingNoExtra = AssertTrue<
  AssertCoveredStrict<Omit<SettingFace, "configure">, SettingsForms>
>;
