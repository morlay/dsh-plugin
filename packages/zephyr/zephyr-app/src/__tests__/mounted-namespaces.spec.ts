// 判据一对：`remote.<组>` 的**读**与**挂**必须闭合，两条互为反面。
//
// ① 有人按名字读 `remote.<组>`，就必须有人挂那一组 —— 漏挂的症状是装配期
//    `既没交 deps、也不在 store 里的依赖：remote.job`，或者运行期 `remote.subagents is not mounted yet`。
// ② 每个 `$mount(remoteDescriptorsOf(<契约>))` 的组名，都要在「谁在读这个名字」的清单里 —— 这层看起来像
//    多余（转发根本不经过它），但它的职责是 `publishNamespace`：把 `remote.<组>` 注册成 cordis 服务名，
//    给**按名字读**的消费方。那些消费方在 `vendor/**` 里、以 `inject: ['remote.job']` 这类字符串写在数组里，
//    `rg` 很难搜到，于是很容易被判成「没有消费方」删掉 —— 删了立刻报上面那句装配期错误（实测）。
//
// 读法（消费方）三种形态都算：`inject: ['remote.x']`、`whenNamespace("x")`、`remoteNamespaceOf(remote, "x")`。
// 挂法两种：我们自己的 `$mount(remoteDescriptorsOf(<契约>))`（组名从契约的 `@RemoteGroup` 读）、
// 以及挂**上游贡献**的（`$mount(SESSION_CONTROLLER_REMOTE)` 这类，组名静态看不出，走白名单 + 证据）。
//
// **两条判据共用一次扫描**：`packages/**` 的整树 `readdir` + 逐文件 `readFile` 只做一遍。
// 全量并行跑时磁盘带宽被同批 spec 抢掉（实测单跑 ~285ms、全量里有两次撞到 3028ms / 3061ms、
// `testTimeout` 是 3000），而原先每条判据各扫两遍（先收契约、再解析挂载点）——四遍扫描里有三遍是白读。
// 不给这条用例单独调大预算：那只是把「同一个 spec 在全量里随时红」藏起来，I/O 该省的还得省。
// 为什么留在用例里而不搬进 `just audit`：见 `.agents/adrs/20261201-mount判据留在用例里共用一次扫描.md`。
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { remoteGroupDeclarationsOf } from "./support/remote-group-source.ts";

/// 仓库根：**绝对路径**（`isolate: false` 时别的 spec 可能改过 cwd，相对路径会扫空）。
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");

/**
 * 挂**上游贡献**的组名（静态看不出，必须写清证据）。
 *
 * 这些组的 descriptor 来自上游（`TYPERT_REMOTE` 产物），不是我们的契约，所以扫源码推不出组名。
 */
const UPSTREAM_MOUNTED: Readonly<Record<string, string>> = {
  session:
    "dsh-session 的 client 行 `$mount(SESSION_CONTROLLER_REMOTE)`（上游 session-controller）",
  llm: "dsh-agent 的 ui 行 `$mount(TYPERT_REMOTE)`（`llm.endpoint.client.ts`，上游 `@deepseek-ai/dsh-llm/remote`；消费方是上游设置页的 `inject: ['remote.llm']`）",
  agentTeams: "dsh-agent-team 的 ui 行自己挂上游那份（`agent-team.ui.ts` 的 onInit：先挂面再装行）",
};

/** 组名 → 谁在读 `remote.<组名>`（人工核过的合同，每项都能指名道姓）。 */
const CONSUMERS: Readonly<Record<string, string>> = {
  job: "上游 jobs-client（inject: remote.job）",
  subagents: "dsh-conversation 的 remote-session（whenNamespace: subagents）",
  sessionReferenceResolver: "上游 ui-reference（remote.sessionReferenceResolver）",
  commands: "上游 ui-commands（remote.commands）",
  workspaceFiles:
    "上游 ui-sidebar-documentpreview / ui-open-in-app（inject: remote.workspaceFiles）",
  workspace: "上游 ClientWorkspaceModel 与我们的 workspace-controller（remote.workspace）",
  terminal: "我们的终端消费方（remote.terminal.attach）",
};

/**
 * 扫描时**整棵不进的目录**：产物（node_modules / dist / target）与测试自己（`__tests__`）。
 *
 * 这是 `readdir(recursive)` 做不到的剪枝：递归列举不会跳目录，走进去会把判据从毫秒级拖成分钟级。
 */
const SKIPPED_DIRS = new Set(["node_modules", "dist", "target", "__tests__"]);

/** 读文件的并发上限：串行读上千个文件是这条判据在全量里唯一会超预算的原因。 */
const READ_CONCURRENCY = 32;

/** 一处 `$mount(remoteDescriptorsOf(<契约类>))`。 */
interface MountSite {
  /** 出现这处挂载的文件（排错用）。 */
  readonly file: string;
  /** 契约类名；组名要靠 `contractGroups` 解析（类与挂载点可能不在同一个文件）。 */
  readonly cls: string;
}

/** 一次扫描的结果：两条判据各取所需，谁都不再读第二遍盘。 */
interface SourceScan {
  /** 契约类名 → 组名（从契约文件上的 `@RemoteGroup({ name })` 读）。 */
  readonly contractGroups: ReadonlyMap<string, string>;
  /** `$mount(remoteDescriptorsOf(<契约类>))` 的每一处。 */
  readonly mountSites: readonly MountSite[];
  /** 按名字读 `remote.<组>` 的组名。 */
  readonly readers: ReadonlySet<string>;
}

/**
 * 递归列 `packages/**` 的 `.ts`（剪掉 `SKIPPED_DIRS`）。
 * @param dir 目录绝对路径。
 * @returns 文件的绝对路径。
 */
async function sourceFilesOf(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      if (SKIPPED_DIRS.has(entry.name)) return [];
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return await sourceFilesOf(path);
      return entry.name.endsWith(".ts") ? [path] : [];
    }),
  );
  return nested.flat();
}

/**
 * 按上限并发地跑 `fn`（保序）。
 * @param items 待处理的项。
 * @param limit 同时在跑的上限。
 * @param fn 每一项的处理。
 * @returns 与 `items` 同序的结果。
 */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        const item = items[index];
        if (item === undefined) continue;
        results[index] = await fn(item);
      }
    }),
  );
  return results;
}

/** 同一个文件里的两条判据共用这一次扫描（`test` 在同一个文件里是串行跑的，缓存只求值一次）。 */
let cachedScan: Promise<SourceScan> | undefined;

/**
 * 扫一遍 `packages/**`，一次拿齐两条判据要的东西。
 * @returns 契约类名、挂载点、按名字读的组名。
 */
async function scanSources(): Promise<SourceScan> {
  cachedScan ??= runScan();
  return await cachedScan;
}

async function runScan(): Promise<SourceScan> {
  const files = await sourceFilesOf(join(REPO_ROOT, "packages"));
  const sources = await mapLimit(files, READ_CONCURRENCY, async (file) => ({
    file,
    text: await readFile(file, "utf8"),
  }));

  const contractGroups = new Map<string, string>();
  const readers = new Set<string>();
  for (const { text } of sources) {
    // 组名从**参数体**里取：不再用「装饰器恰好长这样」的字面正则（见 `support/remote-group-source.ts`）。
    // 上一轮 13 个契约全部扫不到，就是因为契约上多了一个 `descriptor` 字段。
    for (const declaration of remoteGroupDeclarationsOf(text)) {
      const group = declaration.name;
      if (group === undefined) continue;
      // 类名取这一处声明之后的第一个 `class X`：契约的写法就是「装饰器挨着类声明」。
      const cls = /class\s+(\w+)/u.exec(text.slice(declaration.end))?.[1];
      if (cls !== undefined) contractGroups.set(cls, group);
    }
    // 消费方的三种读法。只认「按名字读服务」的字符串：`Symbol("remote.next")` 这类描述不是服务名
    // （排除掉，否则假红）。
    for (const match of text.matchAll(/(?<!Symbol\()['"]remote\.(\w+)['"]/g)) {
      if (match[1] !== undefined) readers.add(match[1]);
    }
    for (const match of text.matchAll(/whenNamespace\(['"](\w+)['"]\)/g)) {
      if (match[1] !== undefined) readers.add(match[1]);
    }
    for (const match of text.matchAll(/remoteNamespaceOf\([^,]+,\s*['"]([\w.]+)['"]\)/g)) {
      if (match[1] !== undefined) readers.add(match[1]);
    }
  }

  // 挂载点在**内存里**解析：`$mount(remoteDescriptorsOf(X))` 可能出现在读到契约文件之前，
  // 内容全部收齐之后再解析就没有先后之分 —— 不需要再读一遍盘。
  const mountSites: MountSite[] = [];
  for (const { file, text } of sources) {
    for (const match of text.matchAll(/\$mount\(remoteDescriptorsOf\((\w+)\)/g)) {
      const cls = match[1];
      if (cls !== undefined) mountSites.push({ file, cls });
    }
  }

  return { contractGroups, mountSites, readers };
}

/**
 * 把挂载点解析成组名。
 * @param scan 扫描结果。
 * @returns `mounted` 是挂出来的组名；`unresolved` 是契约上没有 `@RemoteGroup({ name })` 的那些（**不能当通过**）。
 */
function mountedOf(scan: SourceScan): { mounted: Set<string>; unresolved: MountSite[] } {
  const mounted = new Set<string>();
  const unresolved: MountSite[] = [];
  for (const site of scan.mountSites) {
    const group = scan.contractGroups.get(site.cls);
    if (group === undefined) unresolved.push(site);
    else mounted.add(group);
  }
  return { mounted, unresolved };
}

describe("`remote.<组>` 的读与挂", () => {
  test("每个按名字读的组，都有人挂（否则装配期就是「不在 store 里的依赖」）", async () => {
    const scan = await scanSources();
    // 上游贡献的那几个组静态看不出，靠白名单；其余一律要有我们的 `$mount`。
    const known = new Set([...mountedOf(scan).mounted, ...Object.keys(UPSTREAM_MOUNTED)]);
    const orphans = [...scan.readers].filter((group) => !known.has(group)).sort();
    expect(
      orphans,
      `这些 remote.<组> 有人在读，但没有任何 client 行 \`$mount\` 它（装配期会报「不在 store 里的依赖」）：${orphans.join(", ")}`,
    ).toEqual([]);
  });

  test("每一处挂载的组名都有写清「谁在读」的消费方", async () => {
    const scan = await scanSources();
    const { mounted, unresolved } = mountedOf(scan);
    const orphanContract = unresolved[0];
    if (orphanContract !== undefined) {
      throw new Error(
        `挂载点的契约没有 \`@RemoteGroup({ name })\`：${orphanContract.cls}（${orphanContract.file}）`,
      );
    }
    // 剪枝剪到扫不到任何挂载点时，下面那句 `filter` 天然为空 —— 这条守卫才是「判据没失效」的证据。
    expect(mounted.size, "一个挂载点都没扫到：判据失效").toBeGreaterThan(0);
    const undocumented = [...mounted].filter((group) => CONSUMERS[group] === undefined);
    expect(
      undocumented,
      `这些组挂了 \`$mount\`（发布 remote.<组>）但没写清谁在读：${undocumented.join(", ")}`,
    ).toEqual([]);
  });
});