// 判据：**有人按名字读 `remote.<组>`，就必须有人挂那一组**。
//
// 与 `mounted-namespaces-have-consumers.spec.ts` 是**反面对称**：那条防「挂了没人读」（多余），
// 这条防「有人读没人挂」（漏挂）——漏挂的症状是装配期 `既没交 deps、也不在 store 里的依赖：remote.job`，
// 或者运行期 `remote.subagents is not mounted yet`。
//
// 读法（消费方）三种形态都算：`inject: ['remote.x']`、`whenNamespace("x")`、`remoteNamespaceOf(remote, "x")`。
// 挂法两种：我们自己的 `$mount(remoteDescriptorsOf(<契约>))`（组名从契约的 `@RemoteGroup` 读）、
// 以及挂**上游贡献**的（`$mount(SESSION_CONTROLLER_REMOTE)` 这类，组名静态看不出，走白名单 + 证据）。
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/// 仓库根：**绝对路径**（`isolate: false` 时别的 spec 可能改过 cwd，相对路径会扫空）。
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");
import { describe, expect, test } from "@morlay/zephyr/testing";

/**
 * 挂**上游贡献**的组名（静态看不出，必须写清证据）。
 *
 * 这些组的 descriptor 来自上游（`TYPERT_REMOTE` 产物），不是我们的契约，所以扫源码推不出组名。
 */
const UPSTREAM_MOUNTED: Readonly<Record<string, string>> = {
  session:
    "dsh-session 的 client 行 `$mount(SESSION_CONTROLLER_REMOTE)`（上游 session-controller）",
  agentTeams: "dsh-agent-team 的 ui 行自己挂上游那份（`agent-team.ui.ts` 的 onInit：先挂面再装行）",
};

/** 扫 `packages/**` 的 `.ts`（剪掉 node_modules / dist / target / `__tests__`）。 */
async function walkSources(onFile: (file: string, text: string) => void): Promise<void> {
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (["node_modules", "dist", "target", "__tests__"].includes(entry.name)) continue;
      const file = join(dir, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.name.endsWith(".ts")) onFile(file, await readFile(file, "utf8"));
    }
  };
  await walk(join(REPO_ROOT, "packages"));
}

describe("`remote.<组>` 的读与挂", () => {
  test("每个按名字读的组，都有人挂（否则装配期就是「不在 store 里的依赖」）", async () => {
    const readers = new Set<string>();
    const contractGroups = new Map<string, string>();
    const mounted = new Set<string>();
    await walkSources((_file, text) => {
      for (const match of text.matchAll(
        /@RemoteGroup\(\{ name: "([^"]+)" \}\)[\s\S]{0,200}?class (\w+)/g,
      )) {
        const [, group, cls] = match;
        if (group !== undefined && cls !== undefined) contractGroups.set(cls, group);
      }
      for (const match of text.matchAll(/\$mount\(remoteDescriptorsOf\((\w+)\)/g)) {
        const group = match[1] === undefined ? undefined : contractGroups.get(match[1]);
        if (group !== undefined) mounted.add(group);
      }
      // 消费方的三种读法
      // 只认「按名字读服务」的字符串；`Symbol("remote.next")` 这类描述不是服务名（排除掉，否则假红）。
      for (const match of text.matchAll(/(?<!Symbol\()['"]remote\.(\w+)['"]/g)) {
        if (match[1] !== undefined) readers.add(match[1]);
      }
      for (const match of text.matchAll(/whenNamespace\(['"](\w+)['"]\)/g)) {
        if (match[1] !== undefined) readers.add(match[1]);
      }
      for (const match of text.matchAll(/remoteNamespaceOf\([^,]+,\s*['"]([\w.]+)['"]\)/g)) {
        if (match[1] !== undefined) readers.add(match[1]);
      }
    });
    // 第二次扫：`$mount(remoteDescriptorsOf(X))` 可能出现在读过契约文件之后，补一轮把组名补齐。
    await walkSources((_file, text) => {
      for (const match of text.matchAll(/\$mount\(remoteDescriptorsOf\((\w+)\)/g)) {
        const group = match[1] === undefined ? undefined : contractGroups.get(match[1]);
        if (group !== undefined) mounted.add(group);
      }
    });

    const known = new Set([...mounted, ...Object.keys(UPSTREAM_MOUNTED)]);
    const orphans = [...readers].filter((group) => !known.has(group)).sort();
    expect(
      orphans,
      `这些 remote.<组> 有人在读，但没有任何 client 行 \`$mount\` 它（装配期会报「不在 store 里的依赖」）：${orphans.join(", ")}`,
    ).toEqual([]);
  });
});
