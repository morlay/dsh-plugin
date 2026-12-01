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
import { inject, Injectable, type Context } from "@morlay/zephyr";
import {
  Setting,
  SettingSchema,
  type SettingDocument,
  type SettingNamespaceView,
} from "@morlay/zephyr-app";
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

  update(
    ns: string,
    patch: Record<string, unknown>,
    expectedRevision?: number,
  ): SettingNamespaceView {
    const current = this.sectionOf(ns);
    const merged = mergeTree(current, patch);
    return this.writeSection(ns, merged, expectedRevision);
  }

  replace(
    ns: string,
    section: Record<string, unknown>,
    expectedRevision?: number,
  ): SettingNamespaceView {
    return this.writeSection(ns, structuredClone(section), expectedRevision);
  }

  /** 一个命名空间当前存的**用户层**（文档里没有就是空对象）。 */
  private sectionOf(ns: string): Record<string, unknown> {
    const current = this.load()[ns];
    return typeof current === "object" && current !== null
      ? structuredClone(current as Record<string, unknown>)
      : {};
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

/**
 * 深合并：对象逐键递归，其余类型后写覆盖（数组整体替换，不做元素合并）。
 *
 * `SettingDefault` 用它合并写入补丁、算生效值；`settings/describe` 用它把三层叠起来——
 * 几处是同一份语义，所以只有这一个实现。它与 {@link diffTree} 是**对偶的一对**：
 * `mergeTree(lower, diffTree(lower, user))` 与 `mergeTree(lower, user)` 恒等（见 `setting-user-diff.spec.ts`
 * 的对偶性用例），改一个必须改另一个。
 * @param base - 当前值（不会被改）。
 * @param patch - 要合并进去的键树（不会被改）。
 * @returns 新对象（深拷贝）。
 */
export function mergeTree(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    const previous = out[key];
    out[key] =
      typeof previous === "object" &&
      previous !== null &&
      !Array.isArray(previous) &&
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value)
        ? mergeTree(previous as Record<string, unknown>, value as Record<string, unknown>)
        : structuredClone(value);
  }
  return out;
}

/**
 * 深求差：{@link mergeTree} 的逆运算 —— 只留与 `lower` 不同的键。
 *
 * 口径逐条对偶于 `mergeTree`：
 * - 两边都是普通对象 ⇒ 逐键递归，递归结果为空就不带这个键（**归零**）；
 * - 其余（标量 / 数组 / 对象与标量混搭）⇒ 整体比较，不相等才整段带上（**数组整表**）；
 * - `lower` 有、`user` 没有的键 ⇒ 不出现（`mergeTree` 会从 `lower` 补回来，用户层不表达删除）。
 * @param lower - 下沿（`schema 默认 ⊕ 装配层`，不会被改）。
 * @param user - 要写入的生效值（不会被改）。
 * @returns 只含差异的键树；完全没有差异时是空对象。
 */
export function diffTree(
  lower: Readonly<Record<string, unknown>>,
  user: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(user)) {
    if (!Object.hasOwn(lower, key)) {
      out[key] = structuredClone(value);
      continue;
    }
    const previous = lower[key];
    if (isPlainTree(previous) && isPlainTree(value)) {
      const nested = diffTree(previous, value);
      if (Object.keys(nested).length > 0) out[key] = nested;
      continue;
    }
    if (sameTree(previous, value)) continue;
    out[key] = structuredClone(value);
  }
  return out;
}

/**
 * 是不是 `mergeTree` / `diffTree` 会逐键递归的那种值（普通对象；数组与 null 都不算）。
 * @param value - 待判断的值。
 * @returns 是否按对象递归。
 */
function isPlainTree(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 结构化相等（对象逐键、数组逐项、标量 `===`）。键序不影响结果。
 * @param left - 左值。
 * @param right - 右值。
 * @returns 是否深相等。
 */
function sameTree(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!isPlainTree(left) || !isPlainTree(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    return (
      left.length === right.length && left.every((item, index) => sameTree(item, right[index]))
    );
  }
  const leftKeys = Object.keys(left);
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every((key) => Object.hasOwn(right, key) && sameTree(left[key], right[key]))
  );
}
