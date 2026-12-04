// 外部形状的**读口**：cordis store 里按名字取的服务、`catch` 到的 errno、模板里的捕获组——
// 这些值没有静态类型，一律经这里取值并校验（本包的 `no-unsafe-type-assertion` 全靠它）。
//
// 与 `zephyr` / `zephyr-dev` 等包里的同名模块同一口径。

/** 值是不是可按 key 读的对象（`null` 之外的对象，函数也算）。 */
export function isObjectLike(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/**
 * 判据：值是不是一张表。
 * @param value - 任意值。
 * @returns 是不是表。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 读一个属性 / symbol 键。
 * @param holder - 任意值。
 * @param key - 键。
 * @returns 读到的值，或 `undefined`。
 */
export function propertyOf(holder: unknown, key: PropertyKey): unknown {
  return isObjectLike(holder) ? Reflect.get(holder, key) : undefined;
}

/**
 * 读一个值上的字符串成员（类型不对当没有）。
 * @param holder - 任意值。
 * @param key - 成员名。
 * @returns 字符串，或 `undefined`。
 */
export function stringOf(holder: unknown, key: PropertyKey): string | undefined {
  const value = propertyOf(holder, key);
  return typeof value === "string" ? value : undefined;
}

/**
 * 一个值的 errno 码（`NodeJS.ErrnoException` 的 `code`）。
 * @param value - `catch` 到的值。
 * @returns 码，或 `undefined`。
 */
export function errnoCodeOf(value: unknown): string | undefined {
  return stringOf(value, "code");
}

/**
 * cordis store 的读口（`ctx.get(name, strict?)`：我们的 program 里上游 ctx 常常没声明它）。
 * @param ctx - 上游 ctx。
 * @returns 读口。
 * @throws 它没有 `get`。
 */
export function storeOf(ctx: unknown): (name: string, strict?: boolean) => unknown {
  const get = propertyOf(ctx, "get");
  if (typeof get !== "function") throw new TypeError("[sandbox] ctx 上没有 get");
  return (name: string, strict?: boolean): unknown => Reflect.apply(get, ctx, [name, strict]);
}

/**
 * 按名字取一个服务，并用调用方给的判据收口。
 * @param ctx - 上游 ctx。
 * @param name - 服务名。
 * @param judge - 判据（查这份代码真正用到的那几格）。
 * @returns 服务面，或 `undefined`（没装 / 形状不对）。
 */
export function serviceNamedOf<T>(
  ctx: unknown,
  name: string,
  judge: (value: unknown) => value is T,
): T | undefined {
  const found = storeOf(ctx)(name, false);
  return judge(found) ? found : undefined;
}

/**
 * 判据：值有某个方法（方法名就是调用点真正要调的那一个）。
 * @param value - 候选值。
 * @param name - 方法名。
 * @returns 那个方法在不在。
 */
export function hasMethodOf(value: unknown, name: string): boolean {
  return typeof propertyOf(value, name) === "function";
}
