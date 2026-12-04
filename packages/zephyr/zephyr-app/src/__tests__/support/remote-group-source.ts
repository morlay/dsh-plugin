// `@RemoteGroup` 声明的**源码解析**（两条静态判据共用）：不再用字面正则匹配装饰器文本。
//
// 为什么不再用字面正则：判据原来写的是 `/@RemoteGroup\(\{ name: "([^"]+)" \}\)/`——
// 它要求装饰器**恰好**是 `{ name: "x" }`。装饰器一旦多一个字段（`TypertRemote` / `loadTypertRemote`）
// 或换行写（`@RemoteGroup({\n  name: "x",\n})`），13 个契约全部扫不到，而症状是
// 「按名字读的组没人挂」这种**指向别处**的红。判据的判据是行为，不是源码的排版。
//
// 这里做两件事：
// 1. 把注释抹成等长空白（索引不变）：注释里写 `@RemoteGroup({ name })` 的示例不该被当成声明；
// 2. 按括号配对（跳字符串）取出整个参数体，再在体内取 `name:` 的字符串值。
//
// **不许**改成贪婪匹配：`/[\s\S]*/` 会从第一个装饰器一路吃到文件里最后一个 `}`，
// 于是同一文件里第二个组的方法会被算进第一个组（判据变成永远对）。

/** 一处 `@RemoteGroup` 声明（参数体已解析）。 */
export interface RemoteGroupDeclaration {
  /** 声明在源文件里的起始偏移（`@`）。 */
  readonly index: number;
  /** 参数体结束之后的位置（`)` 之后）。 */
  readonly end: number;
  /** 参数体原文（`{ … }` 包括两层花括号；裸 `()` 时是空串）。 */
  readonly body: string;
  /** 参数体里的 `name:` 值；没写（或不是字符串字面量）时 `undefined`。 */
  readonly name: string | undefined;
}

/**
 * 把注释抹成**等长**空白（换行保留）。
 *
 * 等长是关键：抹完之后偏移与原文一致，调用方可以拿它判位置、再回原文取文本。
 * 字符串里的 `//` 不算注释（`loadTypertRemote: () => import("…//…")` 这类不该被吃掉）。
 * @param source - 源文件内容。
 * @returns 同长度、注释位置变成空白的文本。
 */
function maskComments(source: string): string {
  // `split("")` 而不是 `[...source]`：按 UTF-16 码元拆，下标才与 `slice` 的偏移一致
  // （展开运算符按码点拆，一个 emoji 会占一格，后面的偏移全错位）。
  const out = source.split("");
  const blank = (from: number, to: number): void => {
    for (let i = from; i < to && i < out.length; i += 1) {
      if (out[i] !== "\n") out[i] = " ";
    }
  };
  let i = 0;
  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      // 字符串整段跳过（里面的 `//` / `/*` 不是注释）。
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === char) break;
        i += 1;
      }
      i += 1;
      continue;
    }
    i += 1;
  }
  return out.join("");
}

/**
 * 从 `open` 处（一个 `(`）找与它配对的 `)` 之后的位置。
 *
 * 跳过字符串与注释：`loadTypertRemote: () => import("…")` 里的括号不该参与配对。
 * @param masked - 注释已抹白的文本。
 * @param open - `(` 的偏移。
 * @returns `)` 之后的位置；括号不平衡时给 `-1`。
 */
function indexAfterParens(masked: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < masked.length) {
    const char = masked[i];
    if (char === '"' || char === "'" || char === "`") {
      i += 1;
      while (i < masked.length) {
        if (masked[i] === "\\") {
          i += 2;
          continue;
        }
        if (masked[i] === char) break;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return -1;
}

/**
 * 参数体里的 `name:` 值（只认字符串字面量：`name: "x"` / `name: 'x'` / `name: `x``）。
 * @param body - `@RemoteGroup( … )` 的参数体原文。
 * @returns 组名，或 `undefined`。
 */
function groupNameIn(body: string): string | undefined {
  const matched = /(?:^|[{,\s])name\s*:\s*(?:"([^"]+)"|'([^']+)'|`([^`]+)`)/u.exec(body);
  if (matched === null) return undefined;
  return matched[1] ?? matched[2] ?? matched[3];
}

/**
 * 一份源文件里的全部 `@RemoteGroup( … )` 声明。
 *
 * 每处都取完整参数体，因此：装饰器多字段、换行写、字段顺序不同都能扫到；
 * 且**不会跨过**后面的装饰器（括号配对决定边界）。
 * @param source - 源文件内容。
 * @returns 按出现顺序的声明（注释里的示例不算）。
 */
export function remoteGroupDeclarationsOf(source: string): RemoteGroupDeclaration[] {
  const masked = maskComments(source);
  const found: RemoteGroupDeclaration[] = [];
  const marker = "@RemoteGroup";
  let from = 0;
  while (from < masked.length) {
    const index = masked.indexOf(marker, from);
    if (index === -1) break;
    let cursor = index + marker.length;
    while (cursor < masked.length && /\s/u.test(masked[cursor] ?? "")) cursor += 1;
    if (masked[cursor] !== "(") {
      // `@RemoteGroup` 后面不是调用（例如文档里写成不带括号的形式）：跳过这一处。
      from = index + marker.length;
      continue;
    }
    const end = indexAfterParens(masked, cursor);
    if (end === -1) break;
    const body = source.slice(cursor + 1, end - 1);
    found.push({ index, end, body, name: groupNameIn(body) });
    from = end;
  }
  return found;
}

/**
 * 一处声明之后最近的那个 `class X extends Y`（宿主行的判据）。
 *
 * 窗口按**行**给（`maxLines`）而不是按字符：宿主行的写法是 `@RemoteGroup()` 后面跟几个装饰器再跟
 * `class`，字符数会随装饰器多少变，行数不会（现在的写法是 3–4 行）。
 * @param source - 源文件内容。
 * @param from - 起点偏移（声明结束之后）。
 * @param maxLines - 最多往后看几行。
 * @returns 类名与它继承的类名；窗口内没有 `extends` 时 `undefined`。
 */
export function classAfter(
  source: string,
  from: number,
  maxLines = 8,
): { readonly row: string; readonly contract: string } | undefined {
  const window = source.slice(from).split("\n").slice(0, maxLines).join("\n");
  // **两种继承形态都要认**：
  //   `class X extends YEndpoint`                    —— 契约类的子类；
  //   `class X extends fromCordis(YEndpoint, 上游类)` —— 适配行，**第一参**才是契约。
  // 上一版只认前一种，`fromCordis(...)` 是调用表达式、`[\\w.]+` 匹配不到，于是适配行被判成
  // 「继承的契约没在扫描结果里」。上游组（`ApiSessionControllerHost` / `TeamServiceDefault` 这些）
  // 全是后一种形态。
  const call = /class\s+(\w+)\s+extends\s+fromCordis\s*\(\s*([\w.]+)/u.exec(window);
  if (call !== null) {
    const row = call[1];
    const contract = call[2];
    if (row !== undefined && contract !== undefined) return { row, contract };
  }
  const matched = /class\s+(\w+)\s+extends\s+([\w.]+)/u.exec(window);
  if (matched === null) return undefined;
  const row = matched[1];
  const contract = matched[2];
  if (row === undefined || contract === undefined) return undefined;
  return { row, contract };
}
