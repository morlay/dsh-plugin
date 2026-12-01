// 部署值读点判据的自测：规则与允许清单**唯一**的 home 是 `../deploy-values.ts`，这里按判据逐条断言。
//
// 用例造**真的临时包树**（不假 fs）：判据判的是「这些文件里有没有这类写法」，假树会把路径范围
// （哪一层算、哪些目录跳过）这一层一起假掉——而范围正是这条判据最容易放过东西的地方。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished } from "vitest";
import { isDeployCheckedPath, scanDeployValues } from "../deploy-values.ts";

/**
 * 造一棵临时包树。
 * @param files 相对路径 → 内容。
 * @returns 树的根（绝对路径）。
 */
async function makeTree(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "devkit-deploy-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

describe("部署值读点", () => {
  // 这条是判据的**反向证据**：task-30 / task-44 里那两处旧写法，改成用例常驻下来。
  test("包内自己算 home 就是红（sandbox-file 与 mode-store 的旧写法各一条）", async () => {
    const root = await makeTree({
      "packages/agent-ex/configurable-sandbox/src/sandbox-file.service.ts": [
        'import { dshHomePath } from "@morlay/zephyr-app";',
        "export class SandboxFileDefault {",
        '  readonly path = dshHomePath("sandbox.toml");',
        "}",
      ].join("\n"),
      "packages/agent-ex/session-mode/src/mode-store.ts": [
        'import { dshHomePath } from "@morlay/zephyr-app";',
        "function modesDir(): string {",
        '  return dshHomePath("modes");',
        "}",
      ].join("\n"),
    });
    const { violations } = await scanDeployValues(root);
    expect(violations.map((violation) => violation.file + ":" + String(violation.line))).toEqual([
      "packages/agent-ex/configurable-sandbox/src/sandbox-file.service.ts:3",
      "packages/agent-ex/session-mode/src/mode-store.ts:3",
    ]);
    // 报错要说清「这条读点是什么」与「该怎么改」，不然读者只知道红、不知道该往哪走。
    expect(violations[0]?.what).toBe("dshHomePath()");
    expect(violations[0]?.why).toContain("AppEnv");
  });

  test("同义的三种写法都抓：别名导入、process.homedir、直接取 process.env.DSH_HOME", async () => {
    const root = await makeTree({
      "packages/agent/dsh-attachment/src/attachment.provide.ts": [
        'import { homedir as home } from "node:os";',
        "export const a = () => home();",
        "export const b = () => process.homedir();",
        "export const c = () => process.env.DSH_HOME;",
      ].join("\n"),
    });
    const { violations } = await scanDeployValues(root);
    expect(violations.map((violation) => violation.what)).toEqual([
      "homedir()",
      "process.homedir()",
      "process.env.DSH_HOME",
    ]);
  });

  // 豁免不是「先白名单再说」：每一项都是 dsh 形态下唯一能拿到 home 的地方（bundle 层红线③）。
  test("允许清单里的三份 bundle 不红；清单里没命中的项要报出来（过期项不能替不存在的豁免背书）", async () => {
    const root = await makeTree({
      "packages/dsh-bundle/better-session/src/dsh-bundle.ts": [
        'import { dshHomePath } from "@deepseek-ai/dsh-home-paths";',
        "export const providers = [dshHomePath()];",
      ].join("\n"),
    });
    const { violations, staleAllows } = await scanDeployValues(root);
    expect(violations).toEqual([]);
    // 临时树里没有那三份文件的另一份：它们都算过期项。
    expect(staleAllows).toContain("packages/dsh-bundle/dsh-session-mode-profile/src/dsh-bundle.ts");
  });

  // 范围不是「全仓」：框架层与桌面壳**就是**部署值的产生者，判它们等于判「谁允许你产生这个值」。
  test("范围只管上层三层：框架层 / 桌面壳 / 装配层 / 测试文件都不判", () => {
    expect(isDeployCheckedPath("packages/agent-ex/session-mode/src/mode-store.ts")).toBe(true);
    expect(isDeployCheckedPath("packages/zephyr/zephyr-app/src/home-paths.ts")).toBe(false);
    expect(isDeployCheckedPath("packages/zephyr-desktop/zephyr-desktop-shell/src/failure.ts")).toBe(
      false,
    );
    expect(isDeployCheckedPath("apps/zephyr-custom/src/zephyr.provide.ts")).toBe(false);
    expect(
      isDeployCheckedPath("packages/agent-ex/session-mode/src/__tests__/mode-store.spec.ts"),
    ).toBe(false);
  });

  // 这条判的是**间接读 home**，不是「凡 process.env 就红」：provider 的 `apiKeyEnv`、沙箱规则的
  // `{{ env.X }}` 模板展开都不是数据根这类部署值，套进来只会多两条与被判事实无关的红。
  test("不误报：普通的 process.env 读取不算这条判据的违规", async () => {
    const root = await makeTree({
      "packages/agent/dsh-web-access/src/web-search-ollama.provider.ts": [
        "export const key = () => process.env.SOME_API_KEY;",
      ].join("\n"),
      "packages/agent-ex/configurable-sandbox/src/sandbox-rules.service.ts": [
        "export const source = () => expand(access, process.env);",
      ].join("\n"),
    });
    const { violations } = await scanDeployValues(root);
    expect(violations).toEqual([]);
  });
});
