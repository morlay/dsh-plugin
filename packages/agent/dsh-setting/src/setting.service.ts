// 配置面的默认实现：**只管内存文档**；读写盘全在 `SettingLoader`。
//
// 文档是 `<dataDir>/settings.toml`（TOML 文本，人可读、可手改）。文件不存在就是空文档——
// 首次启动本来就没有，不报错。
//
// **用户层只存 diff**：落盘的是「相对 `schema 默认 ⊕ 装配层 base` 的差异」，不是整份生效值。
// 少了这一层，用户保存过一次之后，装配层再改内置定义（`llm-pi-ai` 的 provider 路由、schema 的默认值）
// 都会被用户层里那份等值副本压住——用户报的「保存 llm-pi-ai 之后内置预设的 provider 丢了」就是它。
//
// **数组字段没有 diff**：`mergeTree` 对数组整体替换、不做元素合并，所以数组只能整表进用户层
// （base `models = [a, b]`、用户删掉 `b` ⇒ 落盘是 `models = [a]` 的整表）。装配层之后再改这张表里的
// 其它元素会被这份副本压住——这是 `mergeTree` 既有语义的直接后果，不是缺陷；「装配层改定义、用户层跟着变」
// 只对对象字段成立。
import type {
  SettingsDescribeOptions,
  SettingsDescriptor,
  SettingsNamespace,
  SettingsPathOp,
} from "@deepseek-ai/dsh-settings";
import { inject, Injectable, type Context } from "@morlay/zephyr";
import {
  Setting,
  SettingSchema,
  type SettingDocument,
  type SettingNamespaceView,
} from "@morlay/zephyr-app";
import {
  diffTree,
  effectiveValueOf,
  isSettingDocument,
  mergeTree,
  namespaceOf,
  redactSettingValue,
  settingsNamespaceOf,
  setPath,
  unsetPath,
} from "./setting-view.ts";
import { SettingLoader } from "./setting-loader.service.ts";

@Injectable()
export class SettingDefault extends Setting {
  private readonly loader = inject(SettingLoader);

  /** 各命名空间的配置 schema（写盘时要从它取**默认层**与**装配层**，diff 才有减数）。 */
  private readonly schemas = inject(SettingSchema);

  private document: SettingDocument | undefined;

  /** 每个命名空间的写入次数（客户端拿它判断视图旧不旧；进程内有效，重启从 0 起）。 */
  private readonly revisions = new Map<string, number>();

  /** 各插件实例的呈现策略（见 {@link configure}）。 */
  private readonly presentations = new Map<object, { auto?: boolean }>();

  /** 装配时把 `SettingLoader` 读到的文档接过来（读不到就是空文档）。 */
  protected async onInit(_ctx: Context): Promise<void> {
    this.document = this.loader.initial() ?? {};
  }

  /** 上游成员：本装配的配置文档永远可写（载体是数据根下的 toml，不是只读闭包）。 */
  get writable(): boolean {
    return true;
  }

  /** 上游成员：配置文档的路径（路径的 home 是 `SettingLoader`，这里只转发）。 */
  get documentPath(): string {
    return this.loader.documentPath;
  }

  /**
   * 上游成员：准备本地编辑并回路径。
   *
   * 上游那份是 cordis `configEditor` 的 profile patch（写前要它铺底）；我们的文档在第一次写入时由
   * `SettingLoader` 建目录并落盘，所以这里只把路径回出去。
   * @returns 配置文档的路径。
   */
  prepareDocument(): Promise<string> {
    return Promise.resolve(this.documentPath);
  }

  /**
   * 当前的**用户层**（返回副本，调用方改它不影响落盘）。
   *
   * 每份命名空间里只有相对 `schema 默认 ⊕ 装配层` 的差异；生效值 = 那两层再合上它。
   * @returns 用户层文档。
   */
  snapshot(): SettingDocument {
    return structuredClone(this.load());
  }

  /**
   * 各插件实例声明的呈现方式。本装配的 `settings/describe` 按 `SettingSchema` 的注册表列命名空间、
   * 不看呈现策略，所以这里只**如实记着**（撤销时清掉），不改变任何行为。
   * @param presentation - 呈现策略。
   * @param owner - 归属实例。
   * @returns 撤销函数。
   */
  configure(presentation: { auto?: boolean }, owner?: object): () => void {
    const key = owner ?? this;
    this.presentations.set(key, { ...presentation });
    return () => {
      this.presentations.delete(key);
    };
  }

  /**
   * 深合并一个命名空间（`patch` 逐键递归，其余类型后写覆盖）。
   *
   * 返回 `void` 与上游一致：调用方要视图就读 `describe()`，不靠返回值。
   * @param ns - 命名空间。
   * @param patch - 要合并进去的键树。
   * @param expectedRevision - 期望的当前 revision；`undefined` 表示不校验。
   * @returns 写完即 resolve。
   */
  async update(ns: SettingsNamespace, patch: object, expectedRevision?: number): Promise<void> {
    const current = this.sectionOf(ns);
    if (!isSettingDocument(patch)) {
      throw new TypeError("[setting] update 的补丁必须是一层普通对象");
    }
    const merged = mergeTree(current, patch);
    this.writeSection(ns, merged, expectedRevision);
  }

  /**
   * 整段覆盖一个命名空间（不与旧值合并）。
   * @param ns - 命名空间。
   * @param section - 该命名空间的新值。
   * @param expectedRevision - 同 `update`。
   * @returns 写完即 resolve。
   */
  async replace(ns: SettingsNamespace, section: object, expectedRevision?: number): Promise<void> {
    const clone: unknown = structuredClone(section);
    if (!isSettingDocument(clone)) {
      throw new TypeError("[setting] replace 的值必须是一层普通对象");
    }
    this.writeSection(ns, clone, expectedRevision);
  }

  /**
   * 按路径改一个命名空间：`set` 写到路径（中途缺对象就建）、`unset` 删掉；空路径指向该段根。
   *
   * 改的是**用户层**（文档里那一份），与 `update` / `replace` 同一个写口，所以 revision 也同一份。
   * @param ns - 命名空间。
   * @param ops - 路径操作序列。
   * @param expectedRevision - 同 `update`。
   * @returns 写完即 resolve。
   */
  async mutate(
    ns: SettingsNamespace,
    ops: readonly SettingsPathOp[],
    expectedRevision?: number,
  ): Promise<void> {
    const current = this.sectionOf(ns);
    for (const op of ops) {
      if (op.op === "set") setPath(current, [...op.path], op.value);
      else unsetPath(current, [...op.path]);
    }
    this.writeSection(ns, current, expectedRevision);
  }

  /**
   * 列出各命名空间的描述（上游 `SettingsForms.describe` 的投影）。
   *
   * **为什么必须有**：上游插件按名字读它——上游 timeline 的 `uiLanguage` getter 就是
   * `ctx.get("settings")?.describe({ redactSecrets: true }).find(item => item.ns === "locale")`。
   * 少了这个方法不是「少一个能力」，是那条上游行在运行期读到 `undefined`（`describe is not a function`），
   * 整个 turn 直接失败。
   *
   * 枚举源头与 `settings/describe` 端点同一份（注册表 ∪ 文档键）；三层合并与脱敏也同一份
   * （`./setting-view.ts`）——两处各写一份，迟早出现「页面里看到的与插件读到的不是一份配置」。
   * @param options - 是否抹掉密钥字段。
   * @returns 每个命名空间一条（`value` 是生效值：schema 默认 ⊕ 装配层 ⊕ 用户层）。
   */
  describe(options?: SettingsDescribeOptions): SettingsDescriptor[] {
    const document = this.snapshot();
    // 命名空间既可能以嵌套对象出现，也可能以**点号扁平键**出现（上游 `SettingsForms` 的写法）：两种都归到同一个 ns。
    const names = new Set<string>([
      ...this.schemas.names(),
      ...Object.keys(document).map((key) => key.split(".")[0] ?? key),
    ]);
    return [...names].map((ns) => this.descriptorOf(ns, document, options));
  }

  /**
   * 一个命名空间的描述（`autoGenerate` / `applies` 与 `settings/describe` 端点取同一口径）。
   * @param ns - 命名空间。
   * @param document - 整份配置文档（用户层的来源）。
   * @param options - 是否抹掉密钥字段。
   * @returns 描述。
   */
  private descriptorOf(
    ns: string,
    document: SettingDocument,
    options?: SettingsDescribeOptions,
  ): SettingsDescriptor {
    const user = namespaceOf(document, ns);
    const base = this.schemas.baseOf(ns);
    const schema = this.schemas.liveOf(ns);
    const value = effectiveValueOf(this.schemas.defaultsOf(ns), base ?? {}, user);
    const redacted = redactSettingValue(schema, value);
    const redact = options?.redactSecrets === true;
    const shown = (layer: unknown): unknown =>
      redact ? redactSettingValue(schema, layer).value : layer;
    return {
      autoGenerate: false,
      // 上游的 `ns` 是名义类型：品牌只在类型面，收口在 `settingsNamespaceOf` 一处。
      ns: settingsNamespaceOf(ns),
      schema: this.schemas.get(ns) ?? { type: "object", dict: {} },
      value: redact ? redacted.value : value,
      ...(base === undefined ? {} : { base: shown(base) }),
      ...(user === undefined ? {} : { user: shown(user) }),
      applies: "live",
      // 上游字段是可变数组：拷一份，别把内部引用漏出去。
      secrets: [...redacted.secrets],
      revision: this.revisions.get(ns) ?? 0,
    };
  }

  /** 一个命名空间当前存的**用户层**（文档里没有就是空对象）。 */
  private sectionOf(ns: string): Record<string, unknown> {
    const current = this.load()[ns];
    return isSettingDocument(current) ? structuredClone(current) : {};
  }

  /**
   * 写一个命名空间：校验 revision → **减掉 `默认 ⊕ base`** → 落盘 → 返回视图。
   *
   * 减数（{@link storedSection}）为空时用户层就是全量——「没有装配层也没有 schema 默认」那一档，
   * 例如 `permission` 这类还没注册 schema 的命名空间。
   * @param ns - 命名空间。
   * @param value - 这次要写入的**生效值**（调用方给的是整段，不是 diff）。
   * @param expectedRevision - 期望的当前 revision；`undefined` 表示不校验。
   * @returns 写后的视图。
   */
  private writeSection(
    ns: string,
    value: Record<string, unknown>,
    expectedRevision?: number,
  ): SettingNamespaceView {
    const revision = this.revisions.get(ns) ?? 0;
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      throw new Error(
        `settings/conflict: 命名空间 "${ns}" 的 revision 是 ${revision}，期望 ${expectedRevision}`,
      );
    }
    const stored = storedSection(this.schemas.defaultsOf(ns), this.schemas.baseOf(ns), value);
    // **归零就删键**，不留 `{}`：留空对象会让视图的 `user` 从「没写过」变成 `{}`，
    // 而上游 `ui-settings-models` 的 `removable`、`config-form` 的 `draft.user` 都按「有没有这个键」判断。
    const next: SettingDocument = { ...this.load() };
    if (Object.keys(stored).length === 0) delete next[ns];
    else next[ns] = stored;
    this.document = next;
    this.loader.save(next);
    const written = revision + 1;
    this.revisions.set(ns, written);
    return {
      ns,
      value: mergeTree(
        mergeTree(this.schemas.defaultsOf(ns), this.schemas.baseOf(ns) ?? {}),
        stored,
      ),
      user: structuredClone(stored),
      revision: written,
    };
  }

  private load(): SettingDocument {
    this.document ??= {};
    return this.document;
  }
}

/**
 * 「减数」：写入时从中减去的下沿 —— **schema 默认 ⊕ 装配层 base**。
 *
 * 两层都要减，不只是 base：`settings/describe` 的 `value` 是「默认 ⊕ base ⊕ 用户层」，
 * 上游前端会把读到的 `value` 整段抄回来提交；只减 base 的话，schema 默认那一层（`retryPolicy`、
 * `defaultInput` 这类）会被当成「用户改过」钉进文档，装配层以后改默认值又被压住。
 *
 * `base` 为 `undefined`（该命名空间没有装配层）时按空层算：`mergeTree` 对 `undefined` 那一侧不贡献键，
 * 结果就是 schema 默认本身。两层都空时减数为空，用户层就是全量。
 * @param defaults - schema 声明的默认值树。
 * @param base - 装配层（行 config）；`undefined` 表示没有这一层。
 * @param value - 调用方要写入的生效值。
 * @returns 只含差异的用户层；完全没有差异时是空对象（调用方据此删键）。
 */
function storedSection(
  defaults: Readonly<Record<string, unknown>>,
  base: Readonly<Record<string, unknown>> | undefined,
  value: Record<string, unknown>,
): Record<string, unknown> {
  return diffTree(mergeTree(defaults, base ?? {}), value);
}

export { diffTree, mergeTree };
