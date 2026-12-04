// patch 里的**表达式节点**：`rows` 里要配「只有运行时才成立的值」（home 派生路径、部署参数）时不能写值本身 ——
// 构建期会把它在本机求值，再写死进 `dist/cordis.patch.yml`，发布物于是带着构建机的路径跑在别人的容器里。
// 写法是 `jsExpr(() => dshHomePath())`：源码原样成为上游 Loader 的 `!!js` 表达式，由运行时的 loader ctx 求值。
//
// 上游口径（只读，按路径看）：`vendor/deepseek-harness/vendor/loader/src/config/utils.ts` 的 `isJsExpr`
// （认 `__jsExpr` 是字符串）与 `interpolate`（`with (ctx)` 里 eval）；YAML 侧的标量标签是
// `vendor/deepseek-harness/vendor/include/src/index.ts` 的 `tag:yaml.org,2002:js`，即 `!!js`——
// `!js` 是未知标签，上游解析期就报错。`dshHomePath` / `dshPath` 由上游 app-boot 在挂 Loader 之前
// `ctx.provide` 进 ctx（`vendor/deepseek-harness/packages/boot/app-boot/src/index.ts:1293`），
// 所以配置表达式里能用它们。

/** 上游 Loader 认的表达式节点：`__jsExpr` 是表达式源文本。 */
export interface JsExpr {
  readonly __jsExpr: string;
}

// `() => …` / `() => { return … }` / `function () { return … }` 的外壳。
const ARROW_SHELL = /^(?:async\s*)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*/u;
const FUNCTION_SHELL = /^(?:async\s+)?function\s*[A-Za-z_$]*\s*\(([^)]*)\)\s*/u;
// 块状函数体：只认一条 `return`，其余语句取不出「一条表达式」。
const RETURN_ONLY = /^\{\s*return\s+([\s\S]*?)\s*;?\s*\}$/u;

const NO_PARAMS = "jsExpr 的参数必须是无参函数，例如 jsExpr(() => dshHomePath())";
const ONE_EXPRESSION = "jsExpr 的函数体必须是一条表达式（或一条 return）";
const NEED_EXPR = "运行时才成立的值要写成 jsExpr(() => …)";

const INDENT = "  ";

// 能直接写成普通标量的键（标识符与常见配置键）；其余按双引号标量写，别让 YAML 换一种解释。
const PLAIN_KEY = /^[A-Za-z_$][\w$.-]*$/u;
// 普通标量不能以这些字符开头（YAML 指示符）。
const INDICATORS = new Set("-?:,[]{}#&*!|>'\"%@`");

function entriesOf(value: object): readonly (readonly [string, unknown])[] {
  const entries: (readonly [string, unknown])[] = Object.entries(value);
  return entries;
}

// 函数源码的外壳剥掉，只留「一条表达式」的源文本。
function expressionText(body: () => unknown): string {
  const source = body.toString().trim();
  const arrow = ARROW_SHELL.exec(source);
  const shell = arrow ?? FUNCTION_SHELL.exec(source);
  if (shell === null) throw new Error(`${NO_PARAMS}（收到 ${source}）`);
  const params = (shell[1] ?? "").trim();
  if (params !== "" && params !== "()") throw new Error(`${NO_PARAMS}（收到 ${source}）`);
  const rest = source.slice(shell[0].length).trim();
  const text = rest.startsWith("{") ? RETURN_ONLY.exec(rest)?.[1]?.trim() : rest;
  if (text === undefined || text === "") throw new Error(`${ONE_EXPRESSION}（收到 ${source}）`);
  return text;
}

/**
 * 把「运行时才算得出来的值」写成 patch 里的表达式节点。
 *
 * 函数体**不求值**，它被当成表达式源文本写进 patch：`jsExpr(() => dshHomePath())` 输出 `!!js dshHomePath()`，
 * 由 loader 在运行时求值。写值本身（`path: dshHomePath()`）会在这里的构建机上求值并写死进发布物。
 *
 * @param body - 无参函数，函数体就是这个表达式的源码（可以是单个表达式，或单个 `return`）。
 * @returns `{ __jsExpr }` 节点。
 * @throws 函数不是无参，或函数体不只是一条表达式。
 */
export function jsExpr(body: () => unknown): JsExpr {
  return { __jsExpr: expressionText(body) };
}

/**
 * 判断一个值是不是表达式节点（与上游 `isJsExpr` 同口径）。
 *
 * @param value - 任意值。
 * @returns 是表达式节点时为 true。
 */
export function isJsExpr(value: unknown): value is JsExpr {
  if (typeof value !== "object" || value === null) return false;
  const expr: unknown = Reflect.get(value, "__jsExpr");
  return typeof expr === "string";
}

/**
 * 值里有没有表达式节点（嵌在哪一层都算）。
 *
 * @param value - 任意值。
 * @returns 有表达式节点时为 true。
 */
export function hasJsExpr(value: unknown): boolean {
  if (isJsExpr(value)) return true;
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return value.some((item) => hasJsExpr(item));
  return entriesOf(value).some(([, item]) => hasJsExpr(item));
}

/**
 * 一个字段的 patch 写法：静态值一行 JSON（与旧输出逐字相同），带表达式节点的值转块状 YAML ——
 * `!!js` 只能落在标量位置，JSON 流式写法表达不了嵌套的表达式。
 *
 * @param key - 字段名（`config` / `disabled`）。
 * @param value - 字段值。
 * @param indent - 字段名所在缩进；值的下级按它再加两格。
 * @returns 行数组，已带缩进，可直接拼进 patch。
 * @throws 值里有写不进 YAML 的东西（函数、`NaN` / `Infinity`、`undefined`、循环引用）。
 */
export function renderPatchField(key: string, value: unknown, indent: string): string[] {
  assertRenderable(value, key, new Set());
  if (!hasJsExpr(value)) return [`${indent}${keyText(key)}: ${JSON.stringify(value)}`];
  const inline = inlineText(value);
  if (inline !== undefined) return [`${indent}${keyText(key)}: ${inline}`];
  return [`${indent}${keyText(key)}:`, ...blockLines(value, indent + INDENT)];
}

/**
 * 表达式节点的源文本。
 *
 * `__jsExpr` 是**上游 Loader 的约定键**（`vendor/…/loader/src/config/utils.ts` 的 `isJsExpr` 按它认），
 * 名字不在这里改；读它走字符串键，代码里因此不出现一个"看起来像私有成员"的标识符。
 * @param expr - 表达式节点（`isJsExpr` 已验过形状）。
 * @returns 表达式源文本。
 * @throws 节点上没有源文本。
 */
function jsExprTextOf(expr: JsExpr): string {
  const text: unknown = Reflect.get(expr, "__jsExpr");
  if (typeof text !== "string") throw new Error(NEED_EXPR);
  return text;
}

// 能在 `key:` 后一行写完的写法（含 `!!js <表达式>`）；块状的值返回 undefined。
function inlineText(value: unknown): string | undefined {
  if (isJsExpr(value)) return `!!js ${expressionScalar(jsExprTextOf(value))}`;
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.length === 0 ? "[]" : undefined;
  if (typeof value === "object") return entriesOf(value).length === 0 ? "{}" : undefined;
  return undefined;
}

// 表达式是单行普通标量时原样写（`!!js dshHomePath()`）；含换行或开头是指示符时按双引号标量写。
function expressionScalar(expr: string): string {
  const plain = !expr.includes("\n") && !INDICATORS.has(expr.slice(0, 1));
  return plain ? expr : JSON.stringify(expr);
}

function keyText(key: string): string {
  return PLAIN_KEY.test(key) ? key : JSON.stringify(key);
}

// 块状 YAML：映射逐键一行，序列逐项一行；标量与「不含表达式节点的子结构」收成一行。
function blockLines(value: unknown, indent: string): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      const inline = inlineText(item);
      if (inline !== undefined) return [`${indent}- ${inline}`];
      if (!hasJsExpr(item)) return [`${indent}- ${JSON.stringify(item)}`];
      // `- ` 顶掉子结构首行的缩进，后面的行照旧按下级缩进写。
      const lines = blockLines(item, indent + INDENT);
      const head = (lines[0] ?? "").slice(indent.length + INDENT.length);
      return [`${indent}- ${head}`, ...lines.slice(1)];
    });
  }
  if (typeof value === "object" && value !== null) {
    return entriesOf(value).flatMap(([key, item]) => renderPatchField(key, item, indent));
  }
  throw new Error(`patch 值不可渲染：${String(value)}`);
}

// 值能不能写进 patch：逐层下钻，写不出 YAML 的东西在构建期就失败（错在构建机上，不在发布物里）。
function assertRenderable(value: unknown, path: string, seen: Set<object>): void {
  if (value === null || isJsExpr(value)) return;
  if (typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return;
    throw new Error(`${path} 不是能写进 patch 的数：${String(value)}`);
  }
  if (typeof value !== "object")
    throw new Error(`${path} 不能写进 patch（${typeof value}）：${NEED_EXPR}`);
  if (seen.has(value)) throw new Error(`${path} 是循环引用：patch 只能是树`);
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertRenderable(item, `${path}[${String(index)}]`, seen));
  } else {
    for (const [key, item] of entriesOf(value)) assertRenderable(item, `${path}.${key}`, seen);
  }
  seen.delete(value);
}
