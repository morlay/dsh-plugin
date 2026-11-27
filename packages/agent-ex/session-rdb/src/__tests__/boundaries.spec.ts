// 面的边界：浏览器半**不引宿主半**，宿主半**不引浏览器半**。
//
// 跨面引用不会在装配期报错（同一个包里路径都能解析），但它会把 node-only 运行时
// （`node:sqlite` / `node:fs` / `createRequire`）拖进浏览器包，或把 React / `.css` 拖进 Node——
// 两种都是启动时才炸。判据是源码里的 import 语句，不跑起来就得红。
//
// 为什么留在根 `__tests__/`：判据是 `src/` 全树的面边界（宿主半与浏览器半互不引用），不属于任何单个面。
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "@morlay/session-rdb/testing";

const SRC = join(import.meta.dirname, "..");

async function sourcesOf(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "vendor") continue;
      files.push(...(await sourcesOf(path)));
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry.name)) files.push(path);
  }
  return files;
}

describe("面的边界", () => {
  test("浏览器半不引宿主半（也不引包根）", async () => {
    const offenders: string[] = [];
    for (const file of await sourcesOf(join(SRC, "ui"))) {
      const source = await readFile(file, "utf8");
      for (const line of source.split("\n")) {
        if (!/^\s*import\b/.test(line) && !/^\s*export\b.*\bfrom\b/.test(line)) continue;
        if (/from "\.\.\/server\//.test(line) || /from "\.\.\/index\.ts"/.test(line)) {
          offenders.push(`${file.replace(SRC, "src")}: ${line.trim()}`);
        }
      }
    }
    expect(offenders, "浏览器半不许引宿主半：要用的纯函数/值放 ./endpoint").toEqual([]);
  });

  test("上游 import 只有那两处具名例外（草稿交接与动作行），出现第三处即红线", async () => {
    // 判据②的可执行形态：它同时覆盖 *.ts 与 *.tsx——旧的 rg 口径 `-g '*.ts'` 漏掉了动作行那一处。
    // 两处例外与它们的销账条件写在 AGENTS.md 判据②与 ADR（上游 import 的两处具名例外）。
    const layer = join(import.meta.dirname, "../../..");
    const offenders: string[] = [];
    for (const file of await sourcesOf(layer)) {
      const source = await readFile(file, "utf8");
      for (const line of source.split("\n")) {
        if (!/from "@deepseek-ai\//.test(line)) continue;
        offenders.push(`${file.replace(layer, "")}: ${line.trim()}`);
      }
    }
    expect(offenders.sort(), "扩展层运行期不 import 上游：要上游的东西经能力层的出口取").toEqual([
      '/session-rdb/src/ui/session-editor/session-editor.store.ts: import { createConversationStore } from "@deepseek-ai/dsh-client-ui-conversation/src/client/stores.ts";',
      '/session-rdb/src/ui/session-editor/user-message-actions.tsx: import { MessageIconActions } from "@deepseek-ai/dsh-client-ui-chat/src/client/chat/MessageIconActions.tsx";',
    ]);
  });

  test("宿主半不引浏览器半", async () => {
    const offenders: string[] = [];
    for (const file of await sourcesOf(join(SRC, "server"))) {
      const source = await readFile(file, "utf8");
      for (const line of source.split("\n")) {
        if (!/^\s*import\b/.test(line)) continue;
        if (/from "\.\.\/ui\//.test(line))
          offenders.push(`${file.replace(SRC, "src")}: ${line.trim()}`);
      }
    }
    expect(offenders, "宿主半不许引浏览器半（React / .css 会把 Node 的模块图带崩）").toEqual([]);
  });
});
