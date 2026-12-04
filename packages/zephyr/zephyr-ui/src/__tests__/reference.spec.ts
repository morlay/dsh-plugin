import { describe, expect, test } from "@morlay/zephyr-ui/testing";
import {
  findReferences,
  formatReference,
  formatReferenceMention,
  isLocalReference,
  parseReference,
  parseReferenceToken,
} from "../client/reference.ts";
import type { Reference } from "../client/reference.ts";

function referencesOf(text: string): readonly (Reference & { readonly slice: string })[] {
  return findReferences(text).map((span) => ({
    slice: text.slice(span.start, span.end),
    ...span.reference,
  }));
}

/**
 * 解析一个 token 并当参照用（用例里的 token 都是合法的：解析不出来就是用例写错了）。
 * @param token - 参照 token。
 * @returns 参照。
 * @throws token 不是合法参照。
 */
function referenceOf(token: string): Reference {
  const parsed = parseReference(token);
  if (parsed === undefined) throw new Error(`[spec] ${token} 不是合法参照`);
  return parsed;
}

/**
 * 一段文本里的第一个参照（没解析出来就给 `undefined`）。
 * @param text - 待扫的文本。
 * @returns 参照，或 `undefined`。
 */
function onlyReference(text: string): Reference | undefined {
  return findReferences(text)[0]?.reference;
}

describe("findReferences 的书写形态", () => {
  test("recognizes a bare skill URI with and without the @ prefix", () => {
    expect(referencesOf("@skill:xxx-skill")).toEqual([
      { slice: "@skill:xxx-skill", protocol: "skill", path: "xxx-skill" },
    ]);
    expect(referencesOf("skill:xxx-skill")).toEqual([
      { slice: "skill:xxx-skill", protocol: "skill", path: "xxx-skill" },
    ]);
  });

  test("reads @path:line:column as a file reference", () => {
    expect(referencesOf("@xxx:1:2")).toEqual([
      { slice: "@xxx:1:2", protocol: "file", path: "xxx", lineStart: 1, column: 2 },
    ]);

    expect(onlyReference("@/abs/path.ts:12")).toEqual({
      protocol: "file",
      path: "/abs/path.ts",
      lineStart: 12,
    });
  });

  test("reads a markdown link with the default file protocol and the label as title", () => {
    expect(referencesOf("[label](src/a.ts)")).toEqual([
      { slice: "[label](src/a.ts)", protocol: "file", path: "src/a.ts", title: "label" },
    ]);
  });

  test("reads the line range in a link fragment", () => {
    expect(referencesOf("[label](src/a.ts#L12-L40)")).toEqual([
      {
        slice: "[label](src/a.ts#L12-L40)",
        protocol: "file",
        path: "src/a.ts",
        title: "label",
        lineStart: 12,
        lineEnd: 40,
      },
    ]);
  });

  test("keeps the official mention form's scheme and puts the label in the title", () => {
    const spans = findReferences("@[label](dsh-session:abc)");
    expect(spans).toHaveLength(1);

    expect(spans[0]?.start).toBe(0);
    expect(spans[0]?.end).toBe("@[label](dsh-session:abc)".length);
    expect(spans[0]?.reference).toEqual({
      protocol: "dsh-session",
      path: "abc",
      title: "label",
    });

    const first = spans[0];
    if (first === undefined) throw new Error("[spec] 没扫到参照");
    expect(formatReference(first.reference)).toBe("dsh-session:abc");
  });
});

describe("@path 的裸路径形态", () => {
  test("reads a bare @path — extension, directory, absolute and quoted-ish forms — as a file reference", () => {
    expect(referencesOf("@mise.toml")).toEqual([
      { slice: "@mise.toml", protocol: "file", path: "mise.toml" },
    ]);
    expect(onlyReference("@src/a.ts")).toEqual({ protocol: "file", path: "src/a.ts" });
    expect(onlyReference("@/abs/path.ts")).toEqual({ protocol: "file", path: "/abs/path.ts" });
    expect(onlyReference("@../up/file.ts")).toEqual({ protocol: "file", path: "../up/file.ts" });
    expect(onlyReference("@.env")).toEqual({ protocol: "file", path: ".env" });
  });

  test("reads the line fragment that follows the path", () => {
    expect(onlyReference("@mise.toml#L12")).toEqual({
      protocol: "file",
      path: "mise.toml",
      lineStart: 12,
    });
    expect(onlyReference("@src/a.ts#L12-L40")).toEqual({
      protocol: "file",
      path: "src/a.ts",
      lineStart: 12,
      lineEnd: 40,
    });
    expect(onlyReference("@src/a.ts#L12C3-L40")).toEqual({
      protocol: "file",
      path: "src/a.ts",
      lineStart: 12,
      lineEnd: 40,
      column: 3,
    });
  });

  test("treats every @handle as a path (this UI has no people to cue)", () => {
    expect(referencesOf("@alice 你好")).toEqual([
      { slice: "@alice", protocol: "file", path: "alice" },
    ]);
    expect(onlyReference("@中文名")).toEqual({ protocol: "file", path: "中文名" });
  });

  test("stops at prose punctuation and whitespace", () => {
    expect(referencesOf("看 @mise.toml 的配置")).toEqual([
      { slice: "@mise.toml", protocol: "file", path: "mise.toml" },
    ]);
    expect(referencesOf("(@mise.toml)")).toEqual([
      { slice: "@mise.toml", protocol: "file", path: "mise.toml" },
    ]);
    expect(referencesOf("@README.md#L1-L3。看")).toEqual([
      { slice: "@README.md#L1-L3", protocol: "file", path: "README.md", lineStart: 1, lineEnd: 3 },
    ]);
  });

  test("rejects a lone at sign and a non-path neighbour", () => {
    expect(referencesOf("@")).toEqual([]);
    expect(referencesOf("@ 你好")).toEqual([]);
    expect(referencesOf("x@y")).toEqual([]);
  });
});

// 输入框的 @file 选择器对含空格的路径落引号 mention（见 @deepseek-ai/dsh-file-reference 的
// formatFileMention），所以引号形态是解析器必须认领的书写。
describe('@"..." 引号形态', () => {
  test("reads a quoted path, spaces included", () => {
    expect(referencesOf('看 @"my file.ts" 的实现')).toEqual([
      { slice: '@"my file.ts"', protocol: "file", path: "my file.ts" },
    ]);
  });

  test("keeps the line fragment that follows the closing quote", () => {
    expect(onlyReference('@"my file.ts"#L12-L40')).toEqual({
      protocol: "file",
      path: "my file.ts",
      lineStart: 12,
      lineEnd: 40,
    });
  });

  test("rejects an unclosed or empty quoted path", () => {
    expect(referencesOf('@"my file.ts')).toEqual([]);
    expect(referencesOf('@""')).toEqual([]);
    expect(referencesOf('看@"my file.ts"')).toEqual([]);
  });
});

describe("裸 URI 的边界", () => {
  test("stops at prose punctuation and whitespace", () => {
    expect(referencesOf("看 file:mise.toml。这段")).toEqual([
      { slice: "file:mise.toml", protocol: "file", path: "mise.toml" },
    ]);
    expect(referencesOf("(file:src/a.ts)")).toEqual([
      { slice: "file:src/a.ts", protocol: "file", path: "src/a.ts" },
    ]);
    expect(referencesOf("file:src/a.ts, 以及 file:b.ts")).toEqual([
      { slice: "file:src/a.ts", protocol: "file", path: "src/a.ts" },
      { slice: "file:b.ts", protocol: "file", path: "b.ts" },
    ]);
  });

  test("requires a word boundary before the construct", () => {
    expect(referencesOf("xfile:y")).toEqual([]);
    expect(referencesOf("skill: 不是引用")).toEqual([]);
    expect(referencesOf("file:")).toEqual([]);
  });

  test("is case insensitive on the scheme and keeps the path as written", () => {
    expect(onlyReference("FILE:src/A.ts")).toEqual({ protocol: "file", path: "src/A.ts" });
    expect(onlyReference("Skill:CodeReview")).toEqual({ protocol: "skill", path: "CodeReview" });
  });

  test("reads line ranges, single lines and columns from the fragment", () => {
    expect(onlyReference("file:src/a.ts#L12-L40")).toEqual({
      protocol: "file",
      path: "src/a.ts",
      lineStart: 12,
      lineEnd: 40,
    });
    expect(onlyReference("file:src/a.ts#L12")).toEqual({
      protocol: "file",
      path: "src/a.ts",
      lineStart: 12,
    });
    expect(onlyReference("file:src/a.ts#L12C3-L40")).toEqual({
      protocol: "file",
      path: "src/a.ts",
      lineStart: 12,
      lineEnd: 40,
      column: 3,
    });
  });
});

describe("http(s) 与外部地址", () => {
  test("parses a link into origin and path", () => {
    expect(referencesOf("[docs](https://example.com/a/b?x=1)")).toEqual([
      {
        slice: "[docs](https://example.com/a/b?x=1)",
        protocol: "https",
        origin: "https://example.com",
        path: "a/b?x=1",
        title: "docs",
      },
    ]);
  });

  test("recognizes a bare autolink URL and a bare email (GFM autolink literal)", () => {
    expect(onlyReference("https://example.com/a/b")).toEqual({
      protocol: "https",
      origin: "https://example.com",
      path: "a/b",
      title: "https://example.com/a/b",
    });
    expect(onlyReference("a@b.com")?.protocol).toBe("mailto");
  });

  test("keeps external addresses out of the link → chip conversion", () => {
    expect(isLocalReference({ protocol: "https", origin: "https://example.com" })).toBe(false);
    expect(isLocalReference({ protocol: "mailto", path: "a@b.com" })).toBe(false);
    expect(isLocalReference({ protocol: "file", path: "src/a.ts" })).toBe(true);
    expect(isLocalReference({ protocol: "skill", path: "code-review" })).toBe(true);
    expect(isLocalReference({ protocol: "dsh-session", path: "abc" })).toBe(true);
  });
});

describe("代码块与 inline code", () => {
  test("ignores references inside fenced and indented code blocks", () => {
    expect(referencesOf("```\nfile:mise.toml\n```")).toEqual([]);
    expect(referencesOf("```md\n[a](b.md)\n```")).toEqual([]);
    expect(referencesOf("    file:mise.toml")).toEqual([]);
  });

  test("ignores references inside inline code", () => {
    expect(referencesOf("`skill:x`")).toEqual([]);
    expect(referencesOf("`[a](b.md)`")).toEqual([]);
    expect(referencesOf("[`file:x`](file:y)")).toEqual([
      { slice: "[`file:x`](file:y)", protocol: "file", path: "y", title: "file:x" },
    ]);
  });

  test("ignores a reference written inside a link label", () => {
    expect(referencesOf("[file:x](y)")).toEqual([
      { slice: "[file:x](y)", protocol: "file", path: "y", title: "file:x" },
    ]);
  });
});

describe("多个引用", () => {
  test("returns spans in document order with offsets into the original text", () => {
    const text = "先 file:mise.toml，再 @skill:code-review，最后 [文档](docs/a.md#L3)";
    const spans = findReferences(text);
    expect(spans.map((span) => text.slice(span.start, span.end))).toEqual([
      "file:mise.toml",
      "@skill:code-review",
      "[文档](docs/a.md#L3)",
    ]);
    expect(spans.map((span) => span.reference)).toEqual([
      { protocol: "file", path: "mise.toml" },
      { protocol: "skill", path: "code-review" },
      { protocol: "file", path: "docs/a.md", title: "文档", lineStart: 3 },
    ]);
    for (const span of spans) {
      expect(text.slice(span.start, span.end).length).toBe(span.end - span.start);
    }
  });

  test("returns nothing for plain prose", () => {
    expect(findReferences("")).toEqual([]);
    expect(findReferences("普通的一段话，没有任何引用")).toEqual([]);
  });
});

describe("parseReference / formatReference", () => {
  test("defaults to the file protocol without a scheme", () => {
    expect(parseReference("src/a.ts")).toEqual({ protocol: "file", path: "src/a.ts" });
    expect(parseReference("src/a.ts#L12-L40")).toEqual({
      protocol: "file",
      path: "src/a.ts",
      lineStart: 12,
      lineEnd: 40,
    });
  });

  test("round-trips the token forms", () => {
    const tokens = [
      "file:src/a.ts",
      "file:src/a.ts#L12",
      "file:src/a.ts#L12-L40",
      "file:src/a.ts#L12C3-L40",
      "file:src/session/",
      "file:src/my%20file.ts#L3",
      "skill:code-review",
      "dsh-session:abc",
    ];
    for (const token of tokens) {
      expect(formatReference(referenceOf(token))).toBe(token);
    }
  });

  test("spells the mention form, quoting only the paths that need it", () => {
    expect(formatReferenceMention({ protocol: "file", path: "src/a.ts" })).toBe("@src/a.ts");
    expect(formatReferenceMention({ protocol: "file", path: "/abs/a.ts" })).toBe("@/abs/a.ts");
    expect(formatReferenceMention({ protocol: "file", path: "src/dir/" })).toBe("@src/dir/");
    expect(formatReferenceMention({ protocol: "file", path: "my file.ts" })).toBe('@"my file.ts"');
    expect(formatReferenceMention({ protocol: "file", path: "my dir/" })).toBe('@"my dir/"');
  });

  // 产出与认领必须是同一份规则：mention 写出去后解析回来还是同一个引用。
  test("round-trips its own mention form through the parser", () => {
    for (const path of ["src/a.ts", "src/dir/", "my file.ts", "my dir/"]) {
      expect(onlyReference(formatReferenceMention({ protocol: "file", path }))).toEqual({
        protocol: "file",
        path,
      });
    }
  });

  test("encodes what would break the token syntax", () => {
    expect(formatReference({ protocol: "file", path: "src/my file(1).ts" })).toBe(
      "file:src/my%20file%281%29.ts",
    );
    expect(parseReference("file:src/my%20file%281%29.ts")).toEqual({
      protocol: "file",
      path: "src/my file(1).ts",
    });
  });

  test("rejects values that carry no reference", () => {
    expect(parseReference("")).toBeUndefined();
    expect(parseReference("file:")).toBeUndefined();
    expect(parseReference("skill:")).toBeUndefined();
    expect(parseReference("skill:not a name")).toBeUndefined();
    expect(parseReference("file:%E0%A4%A")).toBeUndefined();
  });
});

describe("parseReferenceToken", () => {
  test("only accepts explicit scheme tokens (inline code 的判定)", () => {
    expect(parseReferenceToken("file:mise.toml")).toEqual({ protocol: "file", path: "mise.toml" });
    expect(parseReferenceToken("skill:code-review")).toEqual({
      protocol: "skill",
      path: "code-review",
    });
    expect(parseReferenceToken("Makefile")).toBeUndefined();
    expect(parseReferenceToken("pnpm install")).toBeUndefined();
    expect(parseReferenceToken("@mise.toml")).toBeUndefined();
    expect(parseReferenceToken("src/a.ts#L12-L40")).toBeUndefined();
    expect(parseReferenceToken("https://example.com/a")).toEqual({
      protocol: "https",
      origin: "https://example.com",
      path: "a",
    });
  });
});
