// **跨包转出链**：`session` / `fileReferences` 两组的认领动作是宿主行 `onInit` 里的
// `this.depTypert.remotes.register(SESSION_CONTROLLER_REMOTE)`，而那个常量要经两次转出才到上游产物：
//
//   dsh-conversation/src/server/session.endpoint.ts
//     import { SESSION_CONTROLLER_REMOTE } from "./session-controller.remote.ts"   ← 同包相对
//   dsh-conversation/src/server/session-controller.remote.ts
//     export { SESSION_CONTROLLER_REMOTE } from "@morlay/dsh-session/endpoint"      ← 跨包
//   dsh-session/src/endpoint/session-controller.remote.ts
//     export { TYPERT_REMOTE as SESSION_CONTROLLER_REMOTE } from "@deepseek-ai/…/remote"  ← 上游
//
// 这条链断在哪一步，认领就差集里的一条「有行但没装上」——而它其实是好的。
// 所以判据不豁免、不硬编码：把链的解析做成纯函数，用**真实文件内容**喂它。
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  buildUpstreamIndex,
  resolveUpstreamSpecifier,
  type UpstreamEntry,
  type UpstreamReexport,
} from "../remote-claims.ts";

/** 仓库根：本文件在 `devpackages/devkit/src/audit/__tests__/` 下。 */
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "..");

/**
 * 读一个真实文件的源码。
 * @param path - 相对仓库根的路径。
 * @returns 源码。
 */
async function sourceOf(path: string): Promise<string> {
  return await readFile(join(REPO_ROOT, path), "utf8");
}

/** `dsh-conversation` 与 `dsh-session` 的**真实** exports 映射（`package.json` 里指向 `src/` 的那几档）。 */
const ENTRIES: readonly UpstreamEntry[] = [
  { pkg: "@morlay/dsh-conversation", subpath: "./server", file: "src/server/index.ts" },
  { pkg: "@morlay/dsh-session", subpath: "./server", file: "src/server/index.ts" },
  { pkg: "@morlay/dsh-session", subpath: "./endpoint", file: "src/endpoint/index.ts" },
];

/**
 * 一条真实转出（从源码里读出来，不是我编的）。
 * @param pkg - 包名。
 * @param file - 包内相对文件。
 * @param exported - 对外名。
 * @param local - 来源模块里的名字。
 * @param spec - 来源说明符。
 * @returns 事实。
 */
function reexportOf(
  pkg: string,
  file: string,
  exported: string,
  local: string,
  spec: string,
): UpstreamReexport {
  return { pkg, file, exported, local, spec };
}

describe("跨包转出链：认领实参追到上游产物", () => {
  test("真实文件里确实有这条链的三跳（前提成立，否则下面的解析是空谈）", async () => {
    const conversation = await sourceOf(
      "packages/agent/dsh-conversation/src/server/session-controller.remote.ts",
    );
    const sessionDomain = await sourceOf(
      "packages/agent/dsh-session/src/endpoint/session-controller.remote.ts",
    );
    const host = await sourceOf(
      "packages/agent/dsh-conversation/src/server/session.endpoint.ts",
    );
    expect(conversation, "第一跳：同包相对").toContain(
      'export { SESSION_CONTROLLER_REMOTE } from "@morlay/dsh-session/endpoint"',
    );
    expect(sessionDomain, "第二跳：到上游产物").toContain(
      'export { TYPERT_REMOTE as SESSION_CONTROLLER_REMOTE } from "@deepseek-ai/dsh-api-session-controller/remote"',
    );
    // 认领动作本身（r3 拆行后字段名从 `depTypert` 收成 `typert`）。
    expect(host, "认领动作本身").toContain("this.typert.remotes.register(SESSION_CONTROLLER_REMOTE)");
  });

  test("三跳全通：本地常量 → 上游说明符", () => {
    const index = buildUpstreamIndex({
      entries: ENTRIES,
      reexports: [
        // 第一跳（同包相对）：dsh-conversation 的转发文件
        reexportOf(
          "@morlay/dsh-conversation",
          "src/server/session-controller.remote.ts",
          "SESSION_CONTROLLER_REMOTE",
          "SESSION_CONTROLLER_REMOTE",
          "@morlay/dsh-session/endpoint",
        ),
        // 第二跳：会话域的 endpoint 出口再转一次的入口
        reexportOf(
          "@morlay/dsh-session",
          "src/endpoint/index.ts",
          "SESSION_CONTROLLER_REMOTE",
          "SESSION_CONTROLLER_REMOTE",
          "./session-controller.remote.ts",
        ),
        // 第三跳：到上游产物（这里重命名了一次：`TYPERT_REMOTE` → `SESSION_CONTROLLER_REMOTE`）
        reexportOf(
          "@morlay/dsh-session",
          "src/endpoint/session-controller.remote.ts",
          "SESSION_CONTROLLER_REMOTE",
          "TYPERT_REMOTE",
          "@deepseek-ai/dsh-api-session-controller/remote",
        ),
      ],
    });
    expect(
      resolveUpstreamSpecifier(
        {
          pkg: "@morlay/dsh-conversation",
          file: "src/server/session.endpoint.ts",
          local: "SESSION_CONTROLLER_REMOTE",
          specifier: "./session-controller.remote.ts",
        },
        index,
      ),
      "追到上游产物才是认领成立的依据",
    ).toBe("@deepseek-ai/dsh-api-session-controller/remote");
  });

  test("SessionControllerPlugin 那条链也通（fromCordis 的父类实参，另一种认领路径）", () => {
    const index = buildUpstreamIndex({
      entries: ENTRIES,
      reexports: [
        reexportOf(
          "@morlay/dsh-session",
          "src/server/index.ts",
          "SessionControllerPlugin",
          "default",
          "@deepseek-ai/dsh-api-session-controller",
        ),
      ],
    });
    expect(
      resolveUpstreamSpecifier(
        {
          pkg: "@morlay/dsh-conversation",
          file: "src/server/session.endpoint.ts",
          local: "SessionControllerPlugin",
          specifier: "@morlay/dsh-session/server",
        },
        index,
      ),
    ).toBe("@deepseek-ai/dsh-api-session-controller");
  });

  test("追不到就返回 undefined（不许猜、不许硬编码）", () => {
    const index = buildUpstreamIndex({ entries: ENTRIES, reexports: [] });
    expect(
      resolveUpstreamSpecifier(
        { pkg: "@morlay/dsh-conversation", file: "src/x.ts", local: "NOPE", specifier: "./y.ts" },
        index,
      ),
    ).toBeUndefined();
  });

  test("环状转出不会挂住（跳数有界）", () => {
    const index = buildUpstreamIndex({
      entries: ENTRIES,
      reexports: [
        reexportOf(
          "@morlay/dsh-conversation",
          "src/server/a.ts",
          "X",
          "X",
          "./b.ts",
        ),
        reexportOf(
          "@morlay/dsh-conversation",
          "src/server/b.ts",
          "X",
          "X",
          "./a.ts",
        ),
      ],
    });
    expect(
      resolveUpstreamSpecifier(
        { pkg: "@morlay/dsh-conversation", file: "src/server/a.ts", local: "X", specifier: "./b.ts" },
        index,
      ),
    ).toBeUndefined();
  });
});
