// 判据：**每个 `$mount(remoteDescriptorsOf(<组契约>))` 的组名，都在「谁在读这个名字」的清单里**。
//
// 为什么要有这条：这层看起来像多余（转发根本不经过它），但它的职责是 `publishNamespace`——
// 把 `remote.<组>` 注册成 cordis 服务名，给**按名字读**的消费方。那些消费方在 `vendor/**` 里、
// 以字符串写在 `inject: ['remote.job']` 这类数组里，`rg` 很难搜到，于是很容易被判成「没有消费方」删掉。
// 删了会立刻报 `既没交 deps、也不在 store 里的依赖：remote.job`（实测）。
//
// 所以：挂载点存在 ⇒ 必须有写清「谁在读」的消费方；新加挂载点时同时补这一行，否则这条红。
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/// 仓库根：**绝对路径**（`isolate: false` 时别的 spec 可能改过 cwd，相对路径会扫空）。
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
import { describe, expect, test } from "@morlay/zephyr/testing";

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
 * 扫 `packages/**` 的 `.ts`（**剪掉** node_modules / dist / target / `__tests__`：`readdir(recursive)` 不会剪枝，
 * 走进去会把判据从毫秒级拖成分钟级）。
 * @param onFile - 每个文件的内容回调。
 */
async function walkSources(onFile: (file: string, text: string) => void): Promise<void> {
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "target")
        continue;
      if (entry.name === "__tests__") continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.name.endsWith(".ts")) onFile(file, await readFile(file, "utf8"));
    }
  };
  await walk(join(REPO_ROOT, "packages"));
}

/** 契约类名 → 组名（从契约文件上的 `@RemoteGroup({ name })` 读）。 */
async function groupNamesOfContracts(): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  await walkSources((_file, text) => {
    for (const match of text.matchAll(
      /@RemoteGroup\(\{ name: "([^"]+)" \}\)[\s\S]{0,200}?class (\w+)/g,
    )) {
      const [, group, cls] = match;
      if (group !== undefined && cls !== undefined) found.set(cls, group);
    }
  });
  return found;
}

describe("我们的组的 `$mount`", () => {
  test("每一处挂载的组名都有写清「谁在读」的消费方", async () => {
    const groups = await groupNamesOfContracts();
    const mounted = new Set<string>();
    await walkSources((file, text) => {
      for (const match of text.matchAll(/\$mount\(remoteDescriptorsOf\((\w+)\)/g)) {
        const cls = match[1];
        const group = cls === undefined ? undefined : groups.get(cls);
        if (group === undefined) {
          throw new Error(`挂载点的契约没有 \`@RemoteGroup({ name })\`：${String(cls)}（${file}）`);
        }
        mounted.add(group);
      }
    });
    expect(mounted.size, "一个挂载点都没扫到：判据失效").toBeGreaterThan(0);
    const undocumented = [...mounted].filter((group) => CONSUMERS[group] === undefined);
    expect(
      undocumented,
      `这些组挂了 \`$mount\`（发布 remote.<组>）但没写清谁在读：${undocumented.join(", ")}`,
    ).toEqual([]);
  });
});
