// 外部形状的**读口**：值来自 wire（JSON / WebSocket 帧）、反射（构造面、symbol 键）或上游 `object` 面时，
// 一律经这里取值并校验——**不许在调用点 `as`**（`typescript/no-unsafe-type-assertion` 为 error）。
//
// 为什么集中一处：同一条判据（"是不是可按 key 读的对象"、"这个字段是不是函数"）散在十几个文件里时，
// 每处都会各自长出一次断言；收口成一两个判据后，剩下的是"这个值到底该是什么形状"——那才是要写清的东西。

/** 值是不是可按 key 读的对象（`null` 与函数之外的对象；函数也带属性，这里一并算对象）。 */
export function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/**
 * 读一个属性／symbol 键（继承链上的也算）。
 *
 * 返回 `unknown`：形状要由调用方给判据，这里只负责"读"——它替代的是 `(x as {a?: T}).a` 那种断言。
 * @param holder - 任意值（不是对象时给 `undefined`）。
 * @param key - 属性名或 symbol 键。
 * @returns 读到的值，或 `undefined`。
 */
export function propertyOf(holder: unknown, key: PropertyKey): unknown {
  return isObjectLike(holder) ? Reflect.get(holder, key) : undefined;
}

/**
 * 沿原型链读一个 symbol / 字符串键，返回第一个**带这个键**的对象上的值。
 *
 * 装饰器元数据就是这种形态（`@Slot` / `@View` 把声明挂在类及其父类上）。
 * @param start - 起点（一般是 `this.constructor` 或视图类）。
 * @param key - 元数据键。
 * @returns 读到的值，或 `undefined`。
 */
export function inheritedPropertyOf(start: unknown, key: PropertyKey): unknown {
  let current: unknown = start;
  while (isObjectLike(current)) {
    if (key in current) return Reflect.get(current, key);
    current = Object.getPrototypeOf(current);
  }
  return undefined;
}

/**
 * 一个类（或任何按类用的值）的名字。
 *
 * 构造面在静态类型上没有 `name`（`TokenClass` / `abstract new …` 只声明构造签名），所以经反射读一次；
 * 不是函数就是空串（错误文案用，不值得为此抛）。
 * @param value - 类或任意值。
 * @returns 类名，或空串。
 */
export function classNameOf(value: unknown): string {
  const name = propertyOf(value, "name");
  return typeof name === "string" ? name : "";
}

/**
 * 一个实例的**构造面**的名字（`instance.constructor.name`）。
 *
 * 与 {@link classNameOf} 分开：实例自己也可能有 `name` 字段，那是数据不是类名。
 * @param instance - 任意实例。
 * @returns 构造面的类名，或空串。
 */
export function constructorNameOf(instance: unknown): string {
  return classNameOf(propertyOf(instance, "constructor"));
}
/**
 * 把 unknown 收成 `Record<string, unknown>`（读外部形状的**唯一**口）。
 *
 * 用 `in` / `Object.hasOwn` 收窄之后取字段，别整份转一次再到处断言：
 * ```ts
 * if (!isRecord(value)) throw new Error("…");
 * const name = value["name"];
 * ```
 * @param value - 任意值。
 * @returns 是不是可按 key 读的对象。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 取一个 `Record<string, unknown>`；不是就抛（带调用方给的信息）。
 * @param value - 任意值。
 * @param what - 出错文案里的"这是什么"（例如 `"typert 的 params"`）。
 * @returns 同一个对象，收成 record。
 * @throws 值不是对象。
 */
export function recordOf(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${what} 不是对象（拿到 ${typeof value}）`);
  return value;
}

/**
 * 一个值上的函数面：先判 `typeof === "function"`，再包成带类型的调用口。
 *
 * 为什么要有这层：`typeof` 收窄给的是 `Function`（没有调用签名），直接拿它当某个具体签名用只能断言；
 * 这里用 `Reflect.apply` 把"调用"这件事本身做成一个**真类型**的箭头函数，`this` 也跟着传下去。
 * @param holder - 函数所在的对象（调用时的 `this`）。
 * @param key - 属性名。
 * @returns 调用口；该属性不是函数时 `undefined`。
 */
export function callableOf(
  holder: unknown,
  key: PropertyKey,
): ((...args: readonly unknown[]) => unknown) | undefined {
  const target = propertyOf(holder, key);
  if (typeof target !== "function") return undefined;
  return (...args: readonly unknown[]): unknown => Reflect.apply(target, holder, args);
}

/**
 * `catch` 到的值 → `Error`（不是 `Error` 就包一层，保留原始值）。
 * @param value - `catch` 到的值。
 * @returns 一个 `Error`。
 */
export function errorOf(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * 一个错误值的可读文案（`Error` 取 `message`，其余 `String(...)`）。
 * @param value - 任意值。
 * @returns 文案。
 */
export function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/**
 * 一个错误的 errno 码（`SystemError.code`；非字符串就是没有）。
 * @param value - `catch` 到的值。
 * @returns 码，或 `undefined`。
 */
export function errnoCodeOf(value: unknown): string | undefined {
  if (!isObjectLike(value) || !("code" in value)) return undefined;
  const code = Reflect.get(value, "code");
  return typeof code === "string" ? code : undefined;
}