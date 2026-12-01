// 判据：下沉层的两件事 —— 内容映射、两条派生分支。
//
// 为什么单测：这几条分支（text/image/file 映射、create、fork）在 e2e 里很难都覆盖。**归档不在这里**：
// 它由调用方在切到子会话之后做（否则会清空主视图），归 store 那侧判。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { deriveAndReplay, toPromptParts, type DeriveDeps } from "../session-editor.derive.ts";

/** 记录调用的 deps。 */
function depsOf(): {
  deps: DeriveDeps;
  calls: string[];
  prompts: { requestId: string; sessionId: string; content: unknown }[];
} {
  const calls: string[] = [];
  const prompts: { requestId: string; sessionId: string; content: unknown }[] = [];
  let minted = 0;
  return {
    calls,
    prompts,
    deps: {
      async create() {
        calls.push("create");
        return { sessionId: "child-created" };
      },
      async fork(request) {
        calls.push(`fork:${String(request.atSeq)}`);
        return { sessionId: "child-forked" };
      },
      async dropPending(childId) {
        calls.push(`drop:${childId}`);
      },
      async prompt(request) {
        calls.push("prompt");
        prompts.push({
          requestId: request.requestId,
          sessionId: request.sessionId,
          content: request.content,
        });
      },
      mintRequestId() {
        minted += 1;
        return `req-${String(minted)}`;
      },
    },
  };
}

describe("toPromptParts", () => {
  test("text 原样映射", () => {
    expect(toPromptParts([{ type: "text", text: "hi" }])).toEqual([{ type: "text", text: "hi" }]);
  });

  // 这两个用例的**存在理由**是「大声」而不是「过滤」：静默丢掉会让新会话少一张图 / 少一个文件，
  // 而用户看不出来；抛出来那条错直接指向该看的地方（附件重放不了 / 上游违约）。
  test("附件（image / file）重放不了：抛，而不是悄悄丢掉", () => {
    const image = { type: "image", attachment: { attachmentId: "a", mediaType: "image/png" } };
    const file = { type: "file", attachment: { attachmentId: "f", name: "n.txt" } };
    expect(() => toPromptParts([image as never])).toThrow(/附件重放不了/);
    expect(() => toPromptParts([file as never])).toThrow(/附件重放不了/);
  });

  test("用户消息里出现非用户块（上游违约）同样抛", () => {
    expect(() => toPromptParts([{ type: "tool-call" } as never])).toThrow(
      /不可提交的内容块：tool-call/,
    );
  });
});

describe("deriveAndReplay", () => {
  test("空前缀走 create，逐条 prompt 各铸 requestId", async () => {
    const { deps, calls, prompts } = depsOf();
    const result = await deriveAndReplay(deps, {
      sourceId: "s1",
      atSeq: undefined,
      replay: [[{ type: "text", text: "a" }], [{ type: "text", text: "b" }]],
    });
    expect(result).toEqual({ applied: true, sessionId: "child-created" });
    expect(calls).toEqual(["create", "prompt", "prompt"]);
    // 每条 prompt 的 requestId 必须不同（去重键重复会让第二条被拒）。
    expect(prompts.map((p) => p.requestId)).toEqual(["req-1", "req-2"]);
    expect(prompts.every((p) => p.sessionId === "child-created")).toBe(true);
  });

  test("有前缀走 fork（含切点），派生之后**先清继承的待发输入**再重放", async () => {
    const { deps, calls } = depsOf();
    const result = await deriveAndReplay(deps, {
      sourceId: "s1",
      atSeq: 7,
      replay: [[{ type: "text", text: "a" }]],
    });
    expect(result).toEqual({ applied: true, sessionId: "child-forked" });
    // 清在重放之前：反过来的话那条孤儿会排在重放输入前面，先被交付给模型。
    expect(calls).toEqual(["fork:7", "drop:child-forked", "prompt"]);
  });

  test("空前缀（create）没有继承，也就没有那一清", async () => {
    const { deps, calls } = depsOf();
    await deriveAndReplay(deps, { sourceId: "s1", atSeq: undefined, replay: [] });
    expect(calls).toEqual(["create"]);
  });
});
