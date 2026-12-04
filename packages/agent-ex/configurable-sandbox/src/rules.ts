// 沙箱规则：`access` 条目的解析、编译与命中判定。
//
// 三类前缀：`rw <路径>` 追加可写根、`r- <路径>` 只读、`-- <路径>` 拒绝。路径支持 `{{ env.NAME }}`
// 与 glob；`rw` 必须是具体路径（可写根没有通配语义）。相对路径相对**会话工作区**解析。
//
// 模板里的变量未设置或为空时**按前缀分档**：`rw` / `r-` 是用户想要的能力，跳过该条并点名（可选变量
// 不该让整份配置失效）；`--` 是用户写下的边界，跳过它就是静默放宽沙箱，所以照旧整份失败。
import { isAbsolute, resolve, sep } from "node:path";
// 两个纯函数是**值**（契约面只出类型）：从包根（宿主值面）取。
import { canonicalPath, writableRoots } from "@morlay/dsh-sandbox";
import type { SandboxExecutionPolicy } from "@morlay/dsh-sandbox/contract";

const ENV_TEMPLATE = /\{\{\s*env\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

const ACCESS_LINE = /^(rw|r-|--)(?:\s+(.*))?$/u;

const GLOB_META = /[*?[]/;

const REGEX_META = /[\\^$+.(){}|]/;

/**
 * 条目里引用了、但变量未设置或为空的变量名（按出现顺序、去重）。
 *
 * 「未设置」与「空串」是同一件事（XDG 惯例：空串等于未设），判据只有这一处。
 * @param value - 条目原文（或任意含模板的文本）。
 * @param env - 进程环境。
 * @returns 缺失的变量名；全部有值时是空数组。
 */
function unsetEnvNames(value: string, env: NodeJS.ProcessEnv): string[] {
  const names = [...value.matchAll(ENV_TEMPLATE)].flatMap((match) => {
    const name = match[1];
    return name === undefined ? [] : [name];
  });
  return [...new Set(names)].filter((name) => (env[name] ?? "").length === 0);
}

export function expandEnvTemplates(value: string, env: NodeJS.ProcessEnv): string {
  const [missing] = unsetEnvNames(value, env);
  if (missing !== undefined) {
    throw new Error(
      `sandbox rules: "${value}" references the unset environment variable "${missing}"`,
    );
  }
  return value.replace(ENV_TEMPLATE, (_match, name: string) => env[name] ?? "");
}

export function globToRegexSource(pattern: string): string {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index] ?? "";
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        index += 1;
        if (pattern[index + 1] === "/") {
          index += 1;
          source += "(.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
      continue;
    }
    if (char === "?") {
      source += "[^/]";
      continue;
    }
    if (char === "[") {
      const close = pattern.indexOf("]", index + 1);
      if (close === -1) {
        source += "\\[";
        continue;
      }
      const body = pattern.slice(index + 1, close);
      if (body.length === 0) {
        source += "\\[\\]";
        index = close;
        continue;
      }
      source += body.startsWith("!") ? `[^${body.slice(1)}]` : `[${body}]`;
      index = close;
      continue;
    }
    source += REGEX_META.test(char) ? `\\${char}` : char;
  }
  return source;
}

/** 被跳过的条目：`rw` / `r-` 引用的变量未设置或为空（`--` 不跳过，走整份失败）。 */
export interface SkippedAccessEntry {
  /** 条目原文（前缀 + 路径，空白已归一）。 */
  readonly entry: string;

  /** 该条目引用到的、未设置或为空的变量名。 */
  readonly variables: readonly string[];
}

// `RuleSource` 的定义在契约面（`./contract/sandbox-rules.contract.ts`）：契约面的 `SandboxRules.source()`
// 返回它，两个实现按它取同一份规则。这里转出，解析侧的消费方（`./rules.ts` 的老入口）不用改路径。
import type { RuleSource } from "@morlay/configurable-sandbox/contract";
export type { RuleSource };

export interface CompiledPattern {
  readonly source: string;

  readonly regex: RegExp;
}

export interface CompiledRules {
  readonly allowRoots: readonly string[];

  readonly readOnlySubtrees: readonly string[];

  readonly readOnlyPatterns: readonly CompiledPattern[];

  readonly denySubtrees: readonly string[];

  readonly denyPatterns: readonly CompiledPattern[];
}

export function isEmptyRules(rules: CompiledRules): boolean {
  return (
    rules.allowRoots.length === 0 &&
    rules.readOnlySubtrees.length === 0 &&
    rules.readOnlyPatterns.length === 0 &&
    rules.denySubtrees.length === 0 &&
    rules.denyPatterns.length === 0
  );
}

export function withoutAllowRoots(rules: CompiledRules): CompiledRules {
  return rules.allowRoots.length === 0 ? rules : { ...rules, allowRoots: [] };
}

export function parseAccess(input: string | readonly string[] | undefined): RuleSource {
  const lines = (input === undefined ? [] : typeof input === "string" ? [input] : [...input])
    .flatMap((value) => value.split(/\r?\n/u))
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const allowWrite: string[] = [];
  const readOnly: string[] = [];
  const deny: string[] = [];
  for (const line of lines) {
    const match = ACCESS_LINE.exec(line);
    if (match === null) {
      throw new Error(
        `sandbox rules: access entry ${JSON.stringify(line)} must start with "rw " (write), "r- " (read-only) or "-- " (deny)`,
      );
    }
    const rule = (match[2] ?? "").trim();
    if (rule.length === 0) {
      throw new Error(`sandbox rules: access entry ${JSON.stringify(line)} carries no path`);
    }
    if (match[1] === "rw") allowWrite.push(rule);
    else if (match[1] === "r-") readOnly.push(rule);
    else deny.push(rule);
  }
  return { allowWrite, readOnly, deny };
}

/**
 * 把 `access` 条目展开成规则源。
 *
 * `rw` / `r-` 条目引用的变量未设置或为空 → **跳过该条**并交给 `onSkip`（不静默：调用方据此 warn
 * 点名变量与条目）；`--` 条目同样情况 → **抛错**（拒绝规则静默消失 = 沙箱静默放宽）。
 * @param access - 条目（数组或多行文本）。
 * @param env - 展开模板用的环境（生产传 `process.env`）。
 * @param onSkip - 每条被跳过的条目的去向；不传等于接受静默跳过，只该出现在测试里。
 * @returns 展开后的规则源。
 */
export function ruleSourceOf(
  access: string | readonly string[] | undefined,
  env: NodeJS.ProcessEnv,
  onSkip?: (skipped: SkippedAccessEntry) => void,
): RuleSource {
  const parsed = parseAccess(access);
  const optional = (prefix: "rw" | "r-", values: readonly string[]): string[] =>
    values.flatMap((value) => {
      const variables = unsetEnvNames(value, env);
      if (variables.length === 0) return [expandEnvTemplates(value, env)];
      onSkip?.({ entry: `${prefix} ${value}`, variables });
      return [];
    });
  // `--` 先展开：一份文件里既有可跳过的条目、又有不能跳过的条目时，只有「整份失效」这一条 warn
  // 该留下——先报跳过再报退化，读日志的人会以为剩下的规则还在。
  const deny = parsed.deny.map((value) => expandEnvTemplates(value, env));
  return {
    allowWrite: optional("rw", parsed.allowWrite),
    readOnly: optional("r-", parsed.readOnly),
    deny,
  };
}

function absolutize(value: string, workspaceRoot: string): string {
  return isAbsolute(value) ? value : resolve(workspaceRoot, value);
}

function compilePaths(
  values: readonly string[],
  workspaceRoot: string,
): { subtrees: string[]; patterns: CompiledPattern[] } {
  const subtrees: string[] = [];
  const patterns: CompiledPattern[] = [];
  for (const value of values) {
    const absolute = absolutize(value, workspaceRoot);
    if (GLOB_META.test(value)) {
      const pattern = `^${globToRegexSource(absolute)}$`;
      patterns.push({ source: pattern, regex: new RegExp(pattern) });
    } else {
      subtrees.push(canonicalPath(absolute));
    }
  }
  return { subtrees, patterns };
}

export function compileRules(source: RuleSource, workspaceRoot: string): CompiledRules {
  const allowRoots: string[] = [];
  for (const value of source.allowWrite) {
    if (GLOB_META.test(value)) {
      throw new Error(`sandbox rules: rw entry "${value}" must name a concrete path, not a glob`);
    }
    allowRoots.push(canonicalPath(absolutize(value, workspaceRoot)));
  }
  const readOnly = compilePaths(source.readOnly, workspaceRoot);
  const deny = compilePaths(source.deny, workspaceRoot);
  return {
    allowRoots,
    readOnlySubtrees: readOnly.subtrees,
    readOnlyPatterns: readOnly.patterns,
    denySubtrees: deny.subtrees,
    denyPatterns: deny.patterns,
  };
}

// 本包的可写根：官方那份 + `rw` 条目（只在 `workspace-write` 下追加）。
export function writableRootsWith(
  rules: CompiledRules,
  policy: SandboxExecutionPolicy,
): readonly string[] {
  const roots = writableRoots(policy);
  return policy.mode === "workspace-write" ? [...roots, ...rules.allowRoots] : roots;
}

function isUnder(path: string, root: string): boolean {
  if (path === root) return true;
  return path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function matches(
  canonicalTarget: string,
  subtrees: readonly string[],
  patterns: readonly CompiledPattern[],
): boolean {
  for (const subtree of subtrees) {
    if (isUnder(canonicalTarget, subtree)) return true;
  }
  return patterns.some((pattern) => pattern.regex.test(canonicalTarget));
}

export function isDenied(rules: CompiledRules, canonicalTarget: string): boolean {
  return matches(canonicalTarget, rules.denySubtrees, rules.denyPatterns);
}

export function isReadOnly(rules: CompiledRules, canonicalTarget: string): boolean {
  return matches(canonicalTarget, rules.readOnlySubtrees, rules.readOnlyPatterns);
}

export function blocksWrite(rules: CompiledRules, canonicalTarget: string): boolean {
  return isDenied(rules, canonicalTarget) || isReadOnly(rules, canonicalTarget);
}
