import type { Root } from "mdast";
import type {
  CompileContext,
  Extension as MdastExtension,
  Transform,
} from "mdast-util-from-markdown";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import {
  asciiAlpha,
  asciiAlphanumeric,
  asciiDigit,
  markdownLineEnding,
  markdownLineEndingOrSpace,
  unicodePunctuation,
  unicodeWhitespace,
} from "micromark-util-character";
import { gfm } from "micromark-extension-gfm";
import { codes, types } from "micromark-util-symbol";
import type {
  Code,
  Construct,
  Event,
  Extension,
  Previous,
  State,
  Token,
  Tokenizer,
} from "micromark-util-types";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    reference: "reference";
  }
}

// 我们自己的 mdast 节点（`exitReference` 造它、`convertLinks` 把链接换成它）：
// 注册进 `RootContentMap` 之后 `Nodes` 就含它，`enter()` 不必再把节点说成 `Nodes`。
declare module "mdast" {
  /** 一个内联引用节点；引用字段在 `exitReference` 里从 token 序列化后填。 */
  interface ReferenceNode {
    type: "reference";
  }

  interface RootContentMap {
    reference: ReferenceNode;
  }
}

export interface Reference {
  readonly protocol: string;

  readonly origin?: string;

  readonly path?: string;

  readonly title?: string;
  readonly lineStart?: number;
  readonly lineEnd?: number;
  readonly column?: number;
}

export interface ReferenceSpan {
  readonly start: number;
  readonly end: number;
  readonly reference: Reference;
}

const DEFAULT_PROTOCOL = "file";

const EXTERNAL_PROTOCOLS: readonly string[] = ["http", "https", "mailto"];

const LINE_FRAGMENT = /^L(\d+)(?:C(\d+))?(?:-L(\d+))?$/u;

const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/u;

const BARE_PATH = /^([^:]+):(\d+)(?::(\d+))?$/u;

const MENTION_WHITESPACE = /\s/u;

const URI_UNSAFE = /[%#()\s<>"`]/gu;

const PATH_PUNCTUATION: readonly Code[] = [
  codes.slash,
  codes.dash,
  codes.underscore,
  codes.dot,
  codes.plusSign,
  codes.percentSign,
  codes.atSign,
  codes.tilde,
  codes.equalsTo,
];

const TRIGGERS: readonly string[] = [":", "[", "@"];

export function parseReference(value: string, title?: string): Reference | undefined {
  const raw = value.trim();
  if (raw === "") return undefined;
  const matched = SCHEME.exec(raw);
  // 捕获组在 `noUncheckedIndexedAccess` 下是 `string | undefined`：缺了就用默认协议（正则保证有，防御而已）。
  const protocol = matched === null ? DEFAULT_PROTOCOL : (matched[1] ?? DEFAULT_PROTOCOL).toLowerCase();
  let rest = matched === null ? raw : raw.slice(matched[0].length);

  if (matched !== null && /\s/u.test(rest)) return undefined;
  const fragment = splitLineFragment(rest);
  rest = fragment.head;

  let origin: string | undefined;
  if (rest.startsWith("//")) {
    const end = authorityEnd(rest);
    const authority = rest.slice(2, end);
    if (authority === "") return undefined;
    origin = `${protocol}://${authority}`;
    rest = rest.slice(end).replace(/^\//u, "");
  }

  const decoded = protocol === DEFAULT_PROTOCOL ? decodeUri(rest) : rest;
  if (decoded === undefined || (decoded === "" && origin === undefined)) return undefined;
  return {
    protocol,
    ...(origin === undefined ? {} : { origin }),
    ...(decoded === "" ? {} : { path: decoded }),
    ...(title === undefined || title === "" ? {} : { title }),
    ...fragment.lines,
  };
}

export function parseReferenceToken(value: string): Reference | undefined {
  return SCHEME.test(value) ? parseReference(value) : undefined;
}

export function formatReference(reference: Reference): string {
  const protocol = reference.protocol === "" ? DEFAULT_PROTOCOL : reference.protocol;
  const path = reference.path ?? "";

  if (reference.origin !== undefined) {
    return `${reference.origin}${path === "" ? "" : `/${path}`}`;
  }
  return `${protocol}:${encodeUri(path)}${lineFragmentOf(reference)}`;
}

export function isLocalReference(reference: Reference): boolean {
  return !EXTERNAL_PROTOCOLS.includes(reference.protocol);
}

// 引用在提示文本里的 mention 形态：`@` 接路径，路径含空白时用引号包住。
// 谁产出的都走这一个函数归一——消息里是这一形态与「产生方是谁」无关。
export function formatReferenceMention(reference: Reference): string {
  const path = reference.path ?? "";
  return MENTION_WHITESPACE.test(path) ? `@"${path}"` : `@${path}`;
}

export function findReferences(text: string): readonly ReferenceSpan[] {
  const spans: ReferenceSpan[] = [];
  if (text === "" || !TRIGGERS.some((trigger) => text.includes(trigger))) return spans;
  collectReferences(parseReferenceDocument(text), spans);
  return spans;
}

function parseReferenceDocument(text: string): Root {
  return fromMarkdown(text, {
    extensions: [gfm(), referenceSyntax()],
    mdastExtensions: [gfmFromMarkdown(), referenceFromMarkdown()],
  });
}

/**
 * 我们要读的节点面（mdast 的节点与我们在 `exitReference` 里造的那个都满足它）。
 *
 * `position` / `children` 写成「可能显式 `undefined`」：mdast 的声明就是这样
 * （`position?: Position | undefined`），`exactOptionalPropertyTypes` 下两者不是一回事。
 */
interface MarkdownNode {
  type: string;
  value?: string | undefined;
  url?: string | undefined;
  children?: MarkdownNode[] | undefined;
  position?: MarkdownPosition | undefined;
  protocol?: string | undefined;
  origin?: string | undefined;
  path?: string | undefined;
  /** mdast 的 `Definition.title` 可能是 `null`（没有标题），按「空」读。 */
  title?: string | null | undefined;
  lineStart?: number | undefined;
  lineEnd?: number | undefined;
  column?: number | undefined;
}

interface MarkdownPoint {
  readonly line: number;
  readonly column: number;
  /** 字符偏移（`unist` 的 `Point.offset` 是可选成员：解析器一定给，别处不一定）。 */
  readonly offset?: number | undefined;
}

/** 一段位置（`unist` 的 `Position`）。 */
interface MarkdownPosition {
  readonly start: MarkdownPoint;
  readonly end: MarkdownPoint;
}

function collectReferences(node: MarkdownNode, spans: ReferenceSpan[]): void {
  if (node.type === "reference") {
    const reference = referenceOfNode(node);
    // 区间要按字符偏移给：`offset` 缺了（不是解析器产出的节点）就映射不回原文，跳过。
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (reference !== undefined && start !== undefined && end !== undefined) {
      spans.push({ start, end, reference });
    }
  }
  for (const child of node.children ?? []) collectReferences(child, spans);
}

function referenceOfNode(node: MarkdownNode): Reference | undefined {
  const protocol = node.protocol;
  if (protocol === undefined) return undefined;
  return {
    protocol,
    ...(node.origin === undefined ? {} : { origin: node.origin }),
    ...(node.path === undefined ? {} : { path: node.path }),
    ...(typeof node.title === "string" ? { title: node.title } : {}),
    ...(node.lineStart === undefined ? {} : { lineStart: node.lineStart }),
    ...(node.lineEnd === undefined ? {} : { lineEnd: node.lineEnd }),
    ...(node.column === undefined ? {} : { column: node.column }),
  };
}

const previousReference: Previous = function (code) {
  return isBoundary(code);
};

const tokenizeReference: Tokenizer = function (effects, ok, nok) {
  const { events } = this;
  let at = false;
  let head = "";

  return start;

  function start(code: Code): State | undefined {
    if (insideLabel(events)) return nok(code);
    effects.enter("reference");
    if (code === codes.atSign) {
      at = true;
      effects.consume(code);
      return afterAt;
    }
    return headStart(code);
  }

  function afterAt(code: Code): State | undefined {
    if (code === codes.quotationMark) {
      effects.consume(code);
      return quotedPath;
    }
    return asciiAlpha(code) ? headStart(code) : pathStart(code);
  }

  // `@"path with spaces"`：引号内的空格是路径的一部分，换行与未闭合都让整个形态退回普通文本。
  function quotedPath(code: Code): State | undefined {
    if (code === null || markdownLineEnding(code)) return nok(code);
    effects.consume(code);
    return code === codes.quotationMark ? afterQuotedPath : quotedPath;
  }

  function afterQuotedPath(code: Code): State | undefined {
    if (code !== codes.numberSign) return finish(code);
    effects.consume(code);
    return fragmentInside;
  }

  function fragmentInside(code: Code): State | undefined {
    if (isPathCode(code) || code === codes.numberSign) {
      effects.consume(code);
      return fragmentInside;
    }
    return finish(code);
  }

  function headStart(code: Code): State | undefined {
    if (!asciiAlpha(code)) return nok(code);
    head = "";
    return headInside(code);
  }

  function headInside(code: Code): State | undefined {
    if (code === null || !asciiAlpha(code)) return afterHead(code);
    head += String.fromCodePoint(code);
    effects.consume(code);
    return headInside;
  }

  function afterHead(code: Code): State | undefined {
    if (code === codes.colon && isKnownScheme(head)) {
      effects.consume(code);
      return head.toLowerCase() === "skill" ? skillInside : fileInside;
    }

    return at ? pathInside(code) : nok(code);
  }

  function pathStart(code: Code): State | undefined {
    if (!isPathCode(code) || code === codes.atSign) return nok(code);
    effects.consume(code);
    return pathInside;
  }

  function fileInside(code: Code): State | undefined {
    if (!isFileCode(code)) return nok(code);
    effects.consume(code);
    return fileRest;
  }

  function fileRest(code: Code): State | undefined {
    if (isFileCode(code)) {
      effects.consume(code);
      return fileRest;
    }
    return finish(code);
  }

  function skillInside(code: Code): State | undefined {
    if (!isSkillCode(code)) return nok(code);
    effects.consume(code);
    return skillRest;
  }

  function skillRest(code: Code): State | undefined {
    if (isSkillCode(code)) {
      effects.consume(code);
      return skillRest;
    }
    return finish(code);
  }

  function pathInside(code: Code): State | undefined {
    if (isPathCode(code) || code === codes.numberSign) {
      effects.consume(code);
      return pathInside;
    }
    if (code !== codes.colon) return isBoundary(code) ? finish(code) : nok(code);
    effects.consume(code);
    return lineInside;
  }

  function lineInside(code: Code): State | undefined {
    if (!asciiDigit(code)) return nok(code);
    effects.consume(code);
    return lineRest;
  }

  function lineRest(code: Code): State | undefined {
    if (asciiDigit(code)) {
      effects.consume(code);
      return lineRest;
    }
    if (code !== codes.colon) return finish(code);
    effects.consume(code);
    return columnInside;
  }

  function columnInside(code: Code): State | undefined {
    if (!asciiDigit(code)) return nok(code);
    effects.consume(code);
    return columnRest;
  }

  function columnRest(code: Code): State | undefined {
    if (asciiDigit(code)) {
      effects.consume(code);
      return columnRest;
    }
    return finish(code);
  }

  function finish(code: Code): State | undefined {
    if (!isBoundary(code)) return nok(code);
    effects.exit("reference");
    return ok(code);
  }
};

const referenceConstruct: Construct = {
  name: "reference",
  previous: previousReference,
  tokenize: tokenizeReference,
};

const referenceSyntaxExtension: Extension = {
  text: {
    [codes.atSign]: referenceConstruct,
    [codes.lowercaseF]: referenceConstruct,
    [codes.uppercaseF]: referenceConstruct,
    [codes.lowercaseS]: referenceConstruct,
    [codes.uppercaseS]: referenceConstruct,
  },
};

export function referenceSyntax(): Extension {
  return referenceSyntaxExtension;
}

function insideLabel(events: readonly Event[]): boolean {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const token = events[index]?.[1];
    if (token === undefined) continue;
    if (
      (token.type === types.labelLink || token.type === types.labelImage) &&
      Reflect.get(token, "_balanced") !== true
    ) {
      return true;
    }
  }
  return false;
}

function isBoundary(code: Code): boolean {
  return (
    code === null ||
    markdownLineEndingOrSpace(code) ||
    unicodeWhitespace(code) ||
    unicodePunctuation(code)
  );
}

function isPathCode(code: Code): boolean {
  if (code === null || markdownLineEndingOrSpace(code)) return false;
  if (!unicodePunctuation(code)) return true;
  return PATH_PUNCTUATION.includes(code);
}

function isFileCode(code: Code): boolean {
  return isPathCode(code) || code === codes.numberSign || code === codes.colon;
}

function isSkillCode(code: Code): boolean {
  return (
    asciiAlphanumeric(code) ||
    code === codes.dash ||
    code === codes.underscore ||
    code === codes.dot
  );
}

function enterReference(this: CompileContext, token: Token): undefined {
  this.enter({ type: "reference" }, token);
  return undefined;
}

function exitReference(this: CompileContext, token: Token): undefined {
  const node: MarkdownNode | undefined = this.stack[this.stack.length - 1];
  const raw = this.sliceSerialize(token);
  const reference = parseBareReference(raw);
  if (node !== undefined) {
    if (reference === undefined) {
      node.type = "text";
      node.value = raw;
    } else {
      Object.assign(node, reference);
    }
  }
  this.exit(token);
  return undefined;
}

const transformLinks: Transform = function (tree) {
  convertLinks(tree);
};

function convertLinks(parent: MarkdownNode): void {
  const children = parent.children;
  if (children === undefined) return;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];
    if (child === undefined) continue;
    if (child.type === "link") {
      const reference = parseReference(child.url ?? "", labelOf(child));
      if (reference !== undefined) {
        children[index] = referenceNodeOf(reference, child, children[index - 1]);
        continue;
      }
    }
    convertLinks(child);
  }
}

function referenceNodeOf(
  reference: Reference,
  link: MarkdownNode,
  previous: MarkdownNode | undefined,
): MarkdownNode {
  const node: MarkdownNode = { type: "reference", ...reference };
  const position = link.position;
  if (position === undefined) return node;
  node.position = startsAfterAt(previous, position.start) ? atStart(position) : position;
  return node;
}

function startsAfterAt(previous: MarkdownNode | undefined, start: MarkdownPoint): boolean {
  if (previous?.type !== "text" || previous.value?.endsWith("@") !== true) return false;
  const position = previous.position;
  if (position === undefined) return false;
  const end = position.end.offset;
  const from = position.start.offset;
  if (end === undefined || from === undefined || start.offset === undefined) return false;

  return end === start.offset && end - from === previous.value.length;
}

function atStart(position: MarkdownPosition): MarkdownPosition {
  const start = position.start;
  const offset = start.offset;
  return {
    start: {
      line: start.line,
      column: start.column - 1,
      // offset 有就往前挪一格；缺了就没有可挪的区间。
      ...(offset === undefined ? {} : { offset: offset - 1 }),
    },
    end: position.end,
  };
}

function labelOf(node: MarkdownNode): string | undefined {
  const label = textOf(node);
  return label === "" ? undefined : label;
}

function textOf(node: MarkdownNode): string {
  if (node.value !== undefined) return node.value;
  let text = "";
  for (const child of node.children ?? []) text += textOf(child);
  return text;
}

function parseBareReference(raw: string): Reference | undefined {
  const body = raw.startsWith("@") ? raw.slice(1) : raw;
  if (body === "") return undefined;
  if (body.startsWith(QUOTED_PATH)) return parseQuotedReference(body);
  const scheme = SCHEME.exec(body);
  if (scheme !== null && isKnownScheme(scheme[1] ?? "")) return parseReference(body);
  const matched = BARE_PATH.exec(body);
  const path = matched?.[1];
  const line = matched?.[2];
  if (path === undefined || line === undefined) return parseReference(body);
  const decoded = decodeUri(path);
  if (decoded === undefined || decoded === "") return undefined;
  const column = matched?.[3];
  return {
    protocol: DEFAULT_PROTOCOL,
    path: decoded,
    lineStart: Number(line),
    ...(column === undefined ? {} : { column: Number(column) }),
  };
}

// 引号 mention 的起手字符：`@"path with spaces"`。
const QUOTED_PATH = '"';

function parseQuotedReference(body: string): Reference | undefined {
  const end = body.indexOf(QUOTED_PATH, 1);
  if (end === -1) return undefined;
  const path = body.slice(1, end);
  if (path === "") return undefined;
  // 闭合引号之后只允许行号 fragment（`@"a b.ts"#L12-L40`）；其它尾巴说明这不是一个引号引用。
  const fragment = splitLineFragment(body.slice(end + 1));
  if (fragment.head !== "") return undefined;
  return { protocol: DEFAULT_PROTOCOL, path, ...fragment.lines };
}

export function referenceFromMarkdown(): MdastExtension {
  return {
    enter: { reference: enterReference },
    exit: { reference: exitReference },
    transforms: [transformLinks],
  };
}

function isKnownScheme(name: string): boolean {
  const protocol = name.toLowerCase();
  return protocol === "file" || protocol === "skill";
}

function splitLineFragment(value: string): {
  readonly head: string;
  readonly lines: Partial<Pick<Reference, "lineStart" | "lineEnd" | "column">>;
} {
  const hashAt = value.indexOf("#");
  if (hashAt === -1) return { head: value, lines: {} };
  const matched = LINE_FRAGMENT.exec(value.slice(hashAt + 1));
  if (matched === null) return { head: value, lines: {} };
  const lineStart = matched[1];
  if (lineStart === undefined) return { head: value, lines: {} };
  const column = matched[2];
  const lineEnd = matched[3];
  return {
    head: value.slice(0, hashAt),
    lines: {
      lineStart: Number(lineStart),
      ...(column === undefined ? {} : { column: Number(column) }),
      ...(lineEnd === undefined ? {} : { lineEnd: Number(lineEnd) }),
    },
  };
}

function lineFragmentOf(reference: Reference): string {
  if (reference.lineStart === undefined) return "";
  const column = reference.column === undefined ? "" : `C${String(reference.column)}`;
  const lineEnd = reference.lineEnd === undefined ? "" : `-L${String(reference.lineEnd)}`;
  return `#L${String(reference.lineStart)}${column}${lineEnd}`;
}

function authorityEnd(value: string): number {
  for (let index = 2; index < value.length; index += 1) {
    const char = value[index];
    if (char === "/" || char === "?" || char === "#") return index;
  }
  return value.length;
}

function encodeUri(uri: string): string {
  return uri.replace(
    URI_UNSAFE,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
}

function decodeUri(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}