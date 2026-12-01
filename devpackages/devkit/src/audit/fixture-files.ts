// 测试夹具（`packages/**/__tests__/**/fixtures/**`）里的**每一个文件都必须进版本库**。
//
// **为什么是工具**：夹具里假包的目录名必须是 `node_modules`（node 的解析规则），而根 `.gitignore` 的
// `node_modules/` 会把它一起吞掉。`zephyr-dev` 的
// `fixtures/packages/consumer/node_modules/fixture-nested-exports/` 就这么从没进过任何提交：单机（文件还在
// 工作区里）看着绿，换台机器或任何一次清理就变成 `federation-deps-url.spec.ts` 的随机红
// （`expected undefined to be '/_zephyr/@modules/fixture-nested-exports@4.0.0/index.js?v=…'`）。这类
// 「单跑绿、全量红」的故障最贵：错不在代码，在「有个文件从没被提交」这件没人看得见的事。豁免（`.gitignore`
// 的通配 `!**/__tests__/**/fixtures/**/node_modules/**`）靠人记得，判据不靠。
//
// 判法：文件系统 walk 与 `git ls-files` 求差（不看 `git status --ignored` 的文本——那个输出格式不稳），
// 差集里的每一项再用 `git check-ignore` 分成两类：**被 .gitignore 吞了**（这条要咬的错）与**只是没 add**
// （`git add` 就完了）。两类都红，但理由不同，报告里分开说。
import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** 一个没进版本库的夹具文件。 */
export interface FixtureViolation {
  /** 仓库相对路径（`/` 分隔）。 */
  readonly path: string;
  /**
   * `ignored`：被 `.gitignore` 忽略（豁免没盖住它，这条要咬的错）；
   * `untracked`：只是没 `git add`。
   */
  readonly kind: "ignored" | "untracked";
  /** 命中的忽略规则（`.gitignore:4:node_modules/`）；`untracked` 时为 `null`。 */
  readonly rule: string | null;
}

/** 一次全仓扫描的结果。 */
export interface FixtureScan {
  /** 判了多少个夹具文件（扫空 = 绿是假绿，报告里要说出来）。 */
  readonly files: number;
  readonly violations: readonly FixtureViolation[];
}

/** 找 `__tests__` / `fixtures` 时跳过的目录：它们只会在 `fixtures` **之外**出现（`fixtures` 里面整棵收）。 */
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "lib",
  "target",
  "coverage",
  ".turbo",
  ".git",
  ".tmp",
  ".pnpm-store",
  ".dsh-store",
]);

/**
 * 收一棵 `fixtures` 里的所有文件。
 * @param dir - 目录（绝对路径）。
 * @param prefix - 仓库相对的目录前缀。
 * @param out - 收集结果。
 */
async function collectFixtureFiles(dir: string, prefix: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const next = prefix + "/" + entry.name;
    if (entry.isDirectory()) await collectFixtureFiles(join(dir, entry.name), next, out);
    // 软链不往里走：它不会被提交成一个文件（夹具里也没有这种形状）。
    else if (entry.isFile()) out.push(next);
  }
}

/**
 * 在 `__tests__` 下面找 `fixtures`（任何深度），找到就整棵收。
 * @param dir - `__tests__` 目录。
 * @param prefix - 仓库相对的目录前缀。
 * @param out - 收集结果。
 */
async function findFixturesUnder(dir: string, prefix: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const next = prefix + "/" + entry.name;
    if (entry.name === "fixtures") await collectFixtureFiles(join(dir, entry.name), next, out);
    else if (!SKIP_DIRS.has(entry.name)) await findFixturesUnder(join(dir, entry.name), next, out);
  }
}

/**
 * 在 `__tests__` 之外往下找 `__tests__`（剪掉产物目录：那里不会有夹具，只会拖慢扫描）。
 * @param dir - 目录。
 * @param prefix - 仓库相对的目录前缀。
 * @param out - 收集结果。
 */
async function findTests(dir: string, prefix: string, out: string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const next = prefix + "/" + entry.name;
    if (entry.name === "__tests__") await findFixturesUnder(join(dir, entry.name), next, out);
    else if (!SKIP_DIRS.has(entry.name)) await findTests(join(dir, entry.name), next, out);
  }
}

/**
 * 递归列夹具里的文件（相对仓库根、`/` 分隔、排好序）。
 *
 * 只认 `packages` 下 `__tests__` 里任何深度的 `fixtures` 目录，收**里面的每一个文件**——包括夹具里那些
 * `node_modules` 目录下的（夹具里的假包正住在那儿，正是这条要守的那批）。
 * @param root - 仓库根（绝对路径）。
 * @returns 夹具文件路径。
 */
export async function fixtureFilesOf(root: string): Promise<string[]> {
  const out: string[] = [];
  await findTests(join(root, "packages"), "packages", out);
  return out.sort();
}

/**
 * 求差：文件系统里有、版本库里没有的那些。
 * @param files - 夹具文件（{@link fixtureFilesOf} 的输出）。
 * @param tracked - 版本库里的文件（{@link trackedFilesOf} 的输出）。
 * @param rules - 命中的忽略规则（{@link ignoredRulesOf} 的输出）。
 * @returns 没进版本库的那些，各自带上「被忽略」还是「只是没 add」。
 */
export function findUngittedFixtures(
  files: readonly string[],
  tracked: ReadonlySet<string>,
  rules: ReadonlyMap<string, string>,
): FixtureViolation[] {
  const violations: FixtureViolation[] = [];
  for (const path of files) {
    if (tracked.has(path)) continue;
    const rule = rules.get(path);
    violations.push({
      path,
      kind: rule === undefined ? "untracked" : "ignored",
      rule: rule ?? null,
    });
  }
  return violations;
}

/** 一次 git 调用的结果（`check-ignore` 用退出码说「有没有命中」，所以拿不到退出码就判不了）。 */
interface GitResult {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}

/**
 * 在仓库根跑一次 git（stdout 按字节收回：`-z` 的输出是 NUL 分隔的）。
 * @param root - 仓库根。
 * @param args - git 参数。
 * @param input - 喂给 stdin 的内容（`check-ignore --stdin` 要 NUL 分隔的路径）。
 * @returns 退出码与输出。
 */
function git(root: string, args: readonly string[], input = ""): Promise<GitResult> {
  return new Promise((done, fail) => {
    const child = spawn("git", ["-C", root, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", fail);
    child.on("close", (code) =>
      done({
        code: code ?? 1,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
    // git 可能早早退出（参数错就立刻失败），这时再写 stdin 只会得到一个 EPIPE。
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/**
 * 版本库里的文件（相对仓库根、`/` 分隔）。
 * @param root - 仓库根。
 * @returns 已入库的路径集合。
 */
export async function trackedFilesOf(root: string): Promise<Set<string>> {
  const { code, stdout, stderr } = await git(root, ["ls-files", "-z"]);
  if (code !== 0) throw new Error("git ls-files 失败（" + root + "）：" + stderr.trim());
  return new Set(
    stdout
      .toString("utf8")
      .split("\0")
      .filter((path) => path !== ""),
  );
}

/**
 * 逐条问 `git check-ignore`：命中的忽略规则（`.gitignore:4:node_modules/`）。
 *
 * 没被忽略的**不在**返回的表里——「表里没有」与「查不出来」必须能分开（后者抛错，不许当没有忽略）。
 * @param root - 仓库根。
 * @param paths - 要问的路径（相对仓库根）。
 * @returns 路径 → 规则。
 */
export async function ignoredRulesOf(
  root: string,
  paths: readonly string[],
): Promise<Map<string, string>> {
  const rules = new Map<string, string>();
  if (paths.length === 0) return rules;
  const { code, stdout, stderr } = await git(
    root,
    ["check-ignore", "-z", "-v", "--stdin"],
    paths.map((path) => path + "\0").join(""),
  );
  // `check-ignore` 用退出码 1 说「一个都没命中」；其余非零是**真失败**，不是「没有忽略」。
  if (code !== 0 && code !== 1) {
    throw new Error("git check-ignore 失败（" + root + "）：" + stderr.trim());
  }
  const fields = stdout.toString("utf8").split("\0");
  // 每组四个字段：源文件、行号、规则、路径（`-z` 的分隔；末位那个 NUL 之后是空串）。
  if ((fields.length - 1) % 4 !== 0) {
    throw new Error("git check-ignore -z 的输出不是四字段一组（读不懂它，别当没有忽略）");
  }
  for (let index = 0; index + 3 < fields.length; index += 4) {
    const path = fields[index + 3] ?? "";
    const pattern = fields[index + 2] ?? "";
    // `-v` 会把**否定的**规则也打出来（`!…` 决定的结果是「没被忽略」，退出码也说 1）：
    // 这正是夹具豁免的形状，所以它必须被当成「不在表里」，否则豁免生效了判据还说被吞。
    if (pattern.startsWith("!")) continue;
    rules.set(path, (fields[index] ?? "") + ":" + (fields[index + 1] ?? "") + ":" + pattern);
  }
  return rules;
}

/**
 * 扫一遍测试夹具的入库情况。
 * @param root - 仓库根。
 * @returns 判了多少个夹具文件、以及没进库的那些。
 */
export async function scanFixtureFiles(root: string): Promise<FixtureScan> {
  const files = await fixtureFilesOf(root);
  const tracked = await trackedFilesOf(root);
  const rules = await ignoredRulesOf(
    root,
    files.filter((path) => !tracked.has(path)),
  );
  return { files: files.length, violations: findUngittedFixtures(files, tracked, rules) };
}
