// 配置文档的**落盘载体**是 `<dataDir>/settings.toml`：一条判据一条用例。
//
// 三件事各自独立，缺一条就是「看起来迁了其实没迁」：
// - **载体**：写出来的文件叫 `settings.toml`；旧 `settings.json` 不迁、不读、不删（那是用户本地数据）；
// - **编码**：`null` 与多行字符串走 `@morlay/zephyr-app` 那面（`parseToml` / `stringifyToml`），
//   不是本包自己写的第二份规则 —— `reasoningEfforts.off: null` 丢了就是行为变化，不是格式变化；
// - **坏文件**：解析失败**故意吞**、退到空文档，不阻断启动（与 `configurable-sandbox` / `session-mode`
//   的既有口径同一条：配置读不懂时不让人起不来）。
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { bootstrapApplication, type App } from "@morlay/zephyr";
import { AppEnv, RemoteHandlersDefault, Setting } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { at } from "./support/wire.ts";
import { provideSetting } from "../server/setting.provide.ts";
import { settingsNamespaceOf as ns } from "../setting-view.ts";

/** 落盘文件名：只认它。 */
const DOCUMENT = "settings.toml";

/**
 * 本用例专属的数据根（用完删）。
 * @returns 临时目录。
 */
async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dsh-setting-toml-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

/**
 * 起一棵只装设置模块的应用。
 * @param root - 数据根（同一 root 再起一次就是「重启」）。
 * @returns 起好的应用。
 */
async function boot(root: string): Promise<App> {
  const app = await bootstrapApplication({
    providers: [
      { provide: AppEnv, useValue: createTestingAppEnv({ root }) },
      ...provideSetting(),
      RemoteHandlersDefault,
    ],
    timeoutMs: 20_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

describe("配置文档落在 settings.toml", () => {
  test("写盘产生 settings.toml，不产生 settings.json", async () => {
    const root = await makeRoot();
    const app = await boot(root);
    await app.get(Setting).replace(ns("llm-deepseek"), { model: "deepseek-flash" });
    // 卸载时 `SettingLoader` 等写盘队列清空：此刻文件应已在。
    await app.dispose();

    const text = await readFile(join(root, DOCUMENT), "utf8");
    // TOML 的表头写法，而不是 JSON 的花括号。
    expect(text).toContain("[llm-deepseek]");
    expect(text).toContain('model = "deepseek-flash"');
    // 旧载体不再出现：新装的机器上不该有第二个文件。
    await expect(readFile(join(root, "settings.json"), "utf8")).rejects.toThrow();
  });

  test("旧的 settings.json 不迁、不读、不改：启动拿到空文档，文件原样留在原处", async () => {
    const root = await makeRoot();
    const legacy = '{\n  "llm-deepseek": {"model": "from-json"}\n}\n';
    await writeFile(join(root, "settings.json"), legacy, "utf8");

    const app = await boot(root);
    // 不读：用户层是空的（旧文件里的键一个都不进来）。
    expect(app.get(Setting).snapshot()).toEqual({});

    // 写一次之后旧文件仍然一字未动（它是用户本地数据，不迁、不搬、不删）。
    await app.get(Setting).replace(ns("llm-deepseek"), { model: "from-toml" });
    await app.dispose();
    expect(await readFile(join(root, "settings.json"), "utf8")).toBe(legacy);
    expect(await readFile(join(root, DOCUMENT), "utf8")).toContain('model = "from-toml"');
  });

  test("null 往返不丢（reasoningEfforts.off 这类：合法但 wire 拼写为空）", async () => {
    const root = await makeRoot();
    const first = await boot(root);
    await first.get(Setting).replace(ns("llm-pi-ai"), {
      providers: {
        ollama: { models: [{ id: "m", reasoningEfforts: { off: null, high: "high" } }] },
      },
    });
    await first.dispose();

    const second = await boot(root);
    // 逐字读回：少了 `off` 这一档就是「模型不再提供 off」= 行为变化。
    expect(second.get(Setting).snapshot()["llm-pi-ai"]).toEqual({
      providers: {
        ollama: { models: [{ id: "m", reasoningEfforts: { off: null, high: "high" } }] },
      },
    });
  });

  test("含换行的字符串写成多行 TOML，读回逐字不变", async () => {
    const root = await makeRoot();
    const persona = "第一行\n第二行\n\n第四行";
    const first = await boot(root);
    await first.get(Setting).replace(ns("session-mode"), { persona });
    await first.dispose();

    // 人可读的那条规则：含换行的值写成 `"""…"""`（单行转义也往返无损，多行只为人手改）。
    const text = await readFile(join(root, DOCUMENT), "utf8");
    expect(text).toContain('persona = """');

    const second = await boot(root);
    expect(at(second.get(Setting).snapshot(), "session-mode", "persona")).toBe(persona);
  });

  test("坏 toml 故意吞：退到空文档、照常起得来，写一次就覆盖掉坏内容", async () => {
    const root = await makeRoot();
    await writeFile(join(root, DOCUMENT), "这不是 [ 合法 toml", "utf8");

    const app = await boot(root);
    // 读不懂的文档按「没有」处理：配置退到默认，人不会被一个逗号拦在门外。
    expect(app.get(Setting).snapshot()).toEqual({});

    await app.get(Setting).replace(ns("llm-deepseek"), { model: "recovered" });
    await app.dispose();
    // 覆盖之后文件重新可读（坏内容不残留）。
    const third = await boot(root);
    expect(third.get(Setting).snapshot()).toEqual({ "llm-deepseek": { model: "recovered" } });
  });
});
