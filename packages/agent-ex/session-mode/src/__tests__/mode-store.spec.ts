// 模式配置文件的读写：`<AppEnv.dataDir>/modes/*.toml`。多行 persona 要写成 TOML 多行字符串，读回逐字不变。
//
// 第二条是这组用例的**真判据**：值里的反斜杠 / 三引号 / 换行都要往返逐字不变。
// 这一档只能靠框架层的 `stringifyToml`（它按 TOML basic 规则转义）；自己拼多行串时
// 漏掉反斜杠的转义，值里的 `C:\notes` 读回就成 `C:otes`——读侧还静默 catch，用户只会看到「存了不生效」。
//
// 三条用例都直接用临时目录**当数据根**（函数收 `root`，不再是进程环境里那个全局 home）：
// 数据根是部署值，测试直接给值，比改环境变量更接近生产形态。
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseToml } from "@morlay/zephyr-app";
import { describe, expect, test } from "@morlay/session-mode/testing";
import { onTestFinished } from "vitest";
import { loadModeOverrides, removeMode, writeMode } from "@morlay/session-mode";
import { isRecord } from "../record.ts";

/**
 * 读回 TOML 里的 persona 前缀（`parseToml` 给的是运行期形状，按路径取一次）。
 * @param value - `parseToml` 的结果。
 * @returns 前缀；那几层不在就是 `undefined`。
 */
function personaPrefixOf(value: unknown): unknown {
  const persona = isRecord(value) ? value["persona"] : undefined;
  return isRecord(persona) ? persona["prefix"] : undefined;
}

/** 一个空的数据根（`AppEnv.dataDir` 的替身），用例跑完连目录一起删。 */
async function dataRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dsh-mode-store-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

describe("模式配置的 TOML 持久化", () => {
  test("多行 persona 写成多行字符串，读回来一致", async () => {
    const root = await dataRoot();
    await writeMode(root, "coding", {
      name: "编码模式",
      persona: { prefix: "第一行\n第二行", suffix: "" },
      allowTools: [],
    });

    const text = await readFile(join(root, "modes", "coding.toml"), "utf8");
    expect(text).toContain('"""');
    expect(personaPrefixOf(parseToml(text))).toBe("第一行\n第二行");
  });

  test("反斜杠 / 三引号 / 换行的值往返逐字不变", async () => {
    const root = await dataRoot();

    // 三个形状一起上，且每个都咬住旧实现的一个洞：
    // - `C:\notes`：反斜杠后面紧跟字母 n（旧实现按「转义换行」逐字替换，会把这半个写坏）
    // - `\d+`：正则里的反斜杠（跟着 d，不是 TOML 的转义字母）
    // - 真的三引号：写进多行串会被提前闭合
    const prefix = '第一行\n路径 C:\\notes\\a.txt\n正则 \\d+ 与 "引号"\n三引号 """ 结尾';
    await writeMode(root, "escaping", { name: "转义", persona: { prefix, suffix: "" } });

    const text = await readFile(join(root, "modes", "escaping.toml"), "utf8");
    // 判据是**往返逐字相同**，不是「一律写成多行」：含反斜杠的值留在单行转义形
    //（那一形本来就无损，框架层的多行改写对这类值主动让路）。
    expect(personaPrefixOf(parseToml(text))).toBe(prefix);
    // 再走一遍真正的读路径：坏文件在那边是静默消失的，所以这条比上面更接近用户看到的结果。
    expect((await loadModeOverrides(root))["escaping"]).toMatchObject({ persona: { prefix } });
  });

  test("读覆盖、删除后不再出现", async () => {
    const root = await dataRoot();
    await writeMode(root, "custom", { name: "自定义" });
    expect((await loadModeOverrides(root))["custom"]).toMatchObject({ name: "自定义" });

    await removeMode(root, "custom");
    expect((await loadModeOverrides(root))["custom"]).toBeUndefined();
  });
});
