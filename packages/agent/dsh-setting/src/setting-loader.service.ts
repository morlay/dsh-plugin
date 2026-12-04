// 配置文档的**唯一 IO 出口**：启动读一次、每次写回串行落盘、卸载时等到队列清空。
//
// `SettingDefault` 只管内存文档；落盘的并发、失败可见与退出 flush 都在这里。写盘失败不再被吞掉
// （`void writeFile(...).catch(() => undefined)` 是「重启后丢了」最难查的形态）：串行队列 + `console.error`。
//
// **载体是 `<dataDir>/settings.toml`**：编码（`null` 哨兵、多行字符串）全在 `@morlay/zephyr-app` 的
// `parseToml` / `stringifyToml` 那一份里，本包不再持有第二份规则。
// 旧 `settings.json` **不迁、不读、不删**：那是用户本地数据，我们只认 toml。
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { inject, Injectable, type OnDispose, type OnInit } from "@morlay/zephyr";
import { AppEnv, parseToml, stringifyToml } from "@morlay/zephyr-app";
import type { SettingDocument } from "@morlay/zephyr-app";

@Injectable()
export class SettingLoader implements OnInit, OnDispose {
  private readonly env = inject(AppEnv);

  /** 启动时读到的文档（文件不存在就是 `undefined`，调用方按空文档处理）。 */
  private loaded: SettingDocument | undefined;

  /** 串行队列：上一次落盘结束（成功或已记录失败）后才开始下一次。 */
  private queue: Promise<void> = Promise.resolve();

  async onInit(): Promise<void> {
    const text = await readFile(this.documentPath, "utf8").catch(() => undefined);
    this.loaded = text === undefined ? undefined : documentOf(text);
  }

  /**
   * 启动时读到的文档。
   * @returns 磁盘上的文档；没有文件时 `undefined`。
   */
  initial(): SettingDocument | undefined {
    return this.loaded;
  }

  /**
   * 把整份文档排进写盘队列（TOML，末尾带换行；人可读、可手改）。
   * @param document - 要落盘的文档快照。
   */
  save(document: SettingDocument): void {
    const text = stringifyToml(document);
    this.queue = this.queue
      .then(async () => {
        await mkdir(dirname(this.documentPath), { recursive: true });
        await writeFile(this.documentPath, text, "utf8");
        return;
      })
      .catch((error: unknown) => {
        // 事实型观测：写盘失败的原始错误，不吞。
        console.error(`[settings] 写盘失败（${this.documentPath}）：`, error);
      });
  }

  /** 卸载时等到队列清空（未落盘的写不会丢在进程退出里）。 */
  async onDispose(): Promise<void> {
    await this.queue;
  }

  /**
   * 文档路径：数据根下的 `settings.toml`（与 sessions / credentials 同一层）。
   *
   * 公开是给服务面 `Setting.documentPath` 用的：路径只有一个 home（这里），别处不再拼第二份。
   */
  get documentPath(): string {
    return join(this.env.values.dataDir, "settings.toml");
  }
}

/**
 * 一段 TOML 文本 → 配置文档。
 *
 * **坏文件故意吞**，退到空文档 —— 不是漏处理：配置读不懂时让人起不来，比退到默认更糟。
 * 这与本仓既有口径同一条：`configurable-sandbox` 的坏 toml「退到默认、仍起得来」、
 * `session-mode` 的坏文件「按没有处理、模板继续生效」。
 * @param text - 磁盘上的文件内容。
 * @returns 文档；解析失败时 `{}`（调用方按空文档处理）。
 */
function documentOf(text: string): SettingDocument {
  try {
    return parseToml(text);
  } catch (error: unknown) {
    // 事实型观测：坏文件本身要留痕（谁写坏的、坏在哪），但不阻断启动。
    console.error(`[settings] 文档解析失败，按空文档继续：`, error);
    return {};
  }
}
