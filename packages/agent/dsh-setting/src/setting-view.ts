// 一个命名空间的视图怎么算：**三层合并（schema 默认 → 装配层 → 用户层）加按 `role("secret")` 脱敏**。
//
// 两个消费者，同一份语义：
// - `settings/describe` 端点（给浏览器）；
// - 服务面 `Setting.describe`（给宿主内的上游插件，例如上游 timeline 读 `locale`）。
// 抄两份的后果不是「多几行」：两处视图迟早对不上，而症状是「页面里看到的与插件读到的不是一份配置」。
import { redactSecrets, type RedactedSecret } from "@deepseek-ai/dsh-settings";
import type { SettingsNamespace, SettingsSecretView } from "@deepseek-ai/dsh-settings/types";
import type { ConfigSchema, SettingDocument } from "@morlay/zephyr-app";

/** 一个命名空间当前的视图（与上游 `SettingsNamespaceView` 同形的两半：生效值与密钥位）。 */
export interface SettingViewValue {
  /** 生效值（三层合并、已按 schema 抹掉密钥字段）。 */
  readonly value: unknown;
  /** schema 声明的每个密钥位与「有没有值」。 */
  readonly secrets: readonly SettingsSecretView[];
}

/**
 * 一个命名空间的**生效值**：schema 默认 → base（装配层）→ user 三层合并。
 *
 * `user` 只表示「用户显式改过的层」（`ui-settings-models` 的 `removable`、`config-form` 的 `draft.user`
 * 都按这个语义判断），所以这里独立推导，不把 `user` 直接当 `value`。
 * @param defaults - schema 声明的默认值树。
 * @param rowConfig - 装配层（行 config）。
 * @param user - 用户层（可能是 `undefined`）。
 * @returns 合并后的生效值。
 */
export function effectiveValueOf(
  defaults: Readonly<Record<string, unknown>>,
  rowConfig: Readonly<Record<string, unknown>>,
  user: SettingDocument | undefined,
): SettingDocument {
  const layers = mergeTree(
    structuredClone(defaults) as SettingDocument,
    structuredClone(rowConfig) as SettingDocument,
  );
  return user === undefined ? layers : mergeTree(layers, user);
}

/**
 * 按 schema 的 `role("secret")` 抹掉一个值里的密钥字段。
 *
 * 上游 `redactSecrets` 的入参是**活的 schemastery 节点**；注册表存的正是它，只是这里的类型面只声明了
 * `toJSON()`（设置域不把 schemastery 的类型拉进来）。没有注册活 schema 的命名空间原样返回。
 * @param schema - 该命名空间的活 schema。
 * @param value - 要抹的值。
 * @returns 抹掉密钥的值与密钥位清单。
 */
export function redactSettingValue(
  schema: ConfigSchema | undefined,
  value: unknown,
): SettingViewValue {
  if (schema === undefined) return { value, secrets: [] };
  const redacted = redactSecrets(schema as never, value) as {
    readonly value: unknown;
    readonly secrets: readonly RedactedSecret[];
  };
  // 密钥位是上游的可变数组：按本包的 `readonly` 面拷一份，别把可变引用漏出去。
  return { value: redacted.value, secrets: [...redacted.secrets] };
}

/**
 * 取一个命名空间的用户层：嵌套对象 + 点号扁平键合并后的结果。
 * @param document - 整份配置文档。
 * @param ns - 命名空间（`ui-theme` / `llm-deepseek-api-key` …）。
 * @returns 该命名空间的用户层；完全没有时 `undefined`。
 */
export function namespaceOf(document: SettingDocument, ns: string): SettingDocument | undefined {
  const nested = document[ns];
  const flat = Object.entries(document).filter(([key]) => key.startsWith(`${ns}.`));
  if (flat.length === 0) {
    return typeof nested === "object" && nested !== null && !Array.isArray(nested)
      ? (nested as SettingDocument)
      : undefined;
  }
  const value: SettingDocument =
    typeof nested === "object" && nested !== null && !Array.isArray(nested)
      ? structuredClone(nested as SettingDocument)
      : {};
  for (const [key, entry] of flat) setPath(value, key.slice(ns.length + 1).split("."), entry);
  return value;
}

/**
 * 按路径写值（`['a','b']` → `doc.a.b`），中途缺对象就建。
 * @param target - 目标文档（就地改）。
 * @param path - 键路径。
 * @param value - 要写入的值。
 */
export function setPath(target: SettingDocument, path: readonly string[], value: unknown): void {
  if (path.length === 0) return;
  let cursor: SettingDocument = target;
  for (const key of path.slice(0, -1)) {
    const next = cursor[key];
    if (typeof next !== "object" || next === null || Array.isArray(next)) cursor[key] = {};
    cursor = cursor[key] as SettingDocument;
  }
  cursor[path[path.length - 1] as string] = value;
}

/**
 * 按路径删值；路径不通就什么都不做。
 * @param target - 目标文档（就地改）。
 * @param path - 键路径。
 */
export function unsetPath(target: SettingDocument, path: readonly string[]): void {
  if (path.length === 0) return;
  let cursor: SettingDocument = target;
  for (const key of path.slice(0, -1)) {
    const next = cursor[key];
    if (typeof next !== "object" || next === null || Array.isArray(next)) return;
    cursor = next as SettingDocument;
  }
  delete cursor[path[path.length - 1] as string];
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

/**
 * 命名空间名的 branded 收口点：上游 `SettingsNamespace` 是名义类型（`Branded<'SettingsNamespace'>`），
 * 而名字的来源只有注册表与文档键（普通 `string`）。品牌只存在于类型面，**不改运行时值**——
 * 收口集中在这里一处，别处一律传 `string`。
 * @param ns - 命名空间名。
 * @returns 同一个字符串，带上上游的品牌。
 */
export function settingsNamespaceOf(ns: string): SettingsNamespace {
  return ns as SettingsNamespace;
}
