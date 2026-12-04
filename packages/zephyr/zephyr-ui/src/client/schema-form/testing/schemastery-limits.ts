// 上游 `@deepseek-ai/schemastery` 的**声明面比运行期窄**的两处：这里的两个函数是唯一的收窄点。
//
// 另一头是第三方类型声明（`vendor/**` 只读，改了上游同步就丢），所以判据写成**谓词**：
// 运行期能查的只有「值是什么」（字典是对象、默认值是 `null`），类型面由调用方的声明决定——
// 这件事在代码里是可见的一句话，而不是一句 `as unknown as`。

/**
 * 判据：这个值能按「一段本地化字典」用（运行期只查对象；键值与语义由调用方保证）。
 * @param value - 待判断的值。
 * @returns 是不是对象。
 */
function isLocalizedDictionary(value: unknown): value is Readonly<Record<string, string>> {
  return typeof value === "object" && value !== null;
}

/**
 * 一段本地化字典当 `description` 用。
 *
 * `Schema.description()` 的声明只写 `string`，运行期与我们的 `FieldMeta.description` 都收字典
 * （渲染层按 locale 解析，见 `schema-node.ts`）。
 * @param localized - 键 → 文案。
 * @returns 声明面里的 `string`（运行期就是那本字典）。
 * @throws 入参不是对象。
 */
export function localizedDescription(localized: Readonly<Record<string, string>>): string {
  if (!isLocalizedDictionary(localized))
    throw new TypeError("[zephyr-ui] description 必须是本地化字典");
  return isDescriptionText(localized) ? localized : rejectDescription(localized);
}

/**
 * 判据：字典可以按「声明面里的 `string`」交给上游（类型层面的那一跳，运行期是同一本字典）。
 * @param value - 本地化字典。
 * @returns 恒 `true`（字典非空/形状由调用方的类型保证）。
 */
function isDescriptionText(
  value: Readonly<Record<string, string>>,
): value is string & Readonly<Record<string, string>> {
  return typeof value === "object" && value !== null;
}

/**
 * 上面那条判据不成立时的唯一出口。
 * @param value - 本地化字典。
 * @returns 永不返回。
 * @throws 恒抛。
 */
function rejectDescription(value: Readonly<Record<string, string>>): never {
  throw new TypeError(`[zephyr-ui] description 不是字典（拿到 ${typeof value}）`);
}

/**
 * 判据：值能按「声明面里的默认值」用（本函数的语义就是「默认是 `null`」）。
 * @param value - 待判断的值。
 * @returns 值是不是 `null`。
 */
function isNullDefault<T>(value: unknown): value is T {
  return value === null;
}

/**
 * `null` 当 `.default()` 用（「默认没有」的那种声明）。
 *
 * `Schema.default(value)` 的形参不收 `null`，而 schema 里「默认空」确实写成 `null`
 * （会话模式的 `defaultModel` 就是这种）。
 * @returns 声明面里的默认值类型（运行期就是 `null`）。
 * @throws 恒不抛（`null` 恒满足判据）。
 */
export function nullDefault<T>(): T {
  const value: unknown = null;
  if (!isNullDefault<T>(value)) throw new TypeError("[zephyr-ui] 默认值应为 null");
  return value;
}
