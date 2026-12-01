// `FileSystem` 契约的局部闭环：契约面能被一个**真的**上游后端兑现。
//
// 本包没有自己的实现（实现是沙箱域那条行），所以这里用上游 `@deepseek-ai/dsh-fs-local` 当兑现方：
// 它没有沙箱耦合，能在测试里直接 mount。断言走契约声明的四个成员（`resolve` / `processPath` /
// `fileUrl` / `watch` 的类型面），证明契约的投影面既够窄、又真的有人能满足。
//
// `watch` 这一条**不赌 OS 的事件时序**：后端的观察源切到轮询（chokidar 的公开全局开关
// `CHOKIDAR_USEPOLLING`），注册、投递、撤销都落在有界的轮询时钟上。为什么必须切：真实 `fs.watch`
// 在 darwin 上走 FSEvents，它的 `close()` 是 OS 级延迟，同一个调用实测在 0ms–46s 之间随机
// （干净进程里的第一次也 20s+），拿它当判据等于让用例赌机器状态而不是契约。
// 「真收到 FSEvents 事件」归上游 `@deepseek-ai/dsh-fs-local` 自己的 `tests/watch.spec.ts`
// （它用可 mock 的 chokidar seam 断言投递与关闭）；在这里重复一遍只是把无界延迟买回来。
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalFileSystem } from "@deepseek-ai/dsh-fs-local";
import { FileSystem } from "../contract/index.ts";
import { bootstrapApplication, Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { onTestFinished, vi } from "vitest";

/** 测试内的兑现方：上游本地文件系统经 `fromCordis` 接管到本包的契约令牌。 */
@Injectable()
class LocalFs extends fromCordis(FileSystem, LocalFileSystem) {
  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx);
  }
}

async function boot(): Promise<FileSystem> {
  const app = await bootstrapApplication({ providers: [LocalFs], timeoutMs: 10_000 });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app.get(FileSystem);
}

/** 轮询时钟的间隔：既让「投递」在有界时间内发生，也让「撤销后不再投递」的窗口足够宽。 */
const POLL_MS = 25;

/**
 * 把后端的观察源切到轮询，用完还原。
 *
 * 这是本 spec 唯一动进程状态的地方：不还原的话，同一个 worker 里后续 spec 的观察源也会被换掉。
 * 开关没生效时用例不会假绿——它会卡在真实 `fs.watch` 的关闭上，以超时收场。
 */
function usePollingObservation(): void {
  const saved = {
    polling: process.env["CHOKIDAR_USEPOLLING"],
    interval: process.env["CHOKIDAR_INTERVAL"],
  };
  process.env["CHOKIDAR_USEPOLLING"] = "1";
  process.env["CHOKIDAR_INTERVAL"] = String(POLL_MS);
  onTestFinished(() => {
    for (const [key, value] of [
      ["CHOKIDAR_USEPOLLING", saved.polling],
      ["CHOKIDAR_INTERVAL", saved.interval],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

describe("FileSystem 契约：上游后端真能兑现", () => {
  test("`resolve` 给出规范路径，`processPath` / `fileUrl` 与它一致", async () => {
    const root = await mkdtemp(join(tmpdir(), "dsh-fs-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "note.txt");
    await writeFile(file, "hello\n", "utf8");

    const fs = await boot();
    const target = await fs.resolve(file);
    expect(fs.processPath(target)).toBe(await realpath(file));
    expect(fs.fileUrl(target)).toBe(new URL(`file://${await realpath(file)}`).href);
  });

  test("`watch` 是契约面的一部分：对还不存在的目标能开出一条观察，关掉之后不再投递", async () => {
    usePollingObservation();
    const root = await mkdtemp(join(tmpdir(), "dsh-fs-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const absent = join(root, "absent.txt");

    const fs = await boot();
    const target = await fs.resolve(absent);
    const changed = vi.fn<(error?: Error) => void>();
    // 撤销面也挂在 teardown 上：用例中途失败时监听器不能留在这个 worker 里，否则它会拖慢后面所有观察。
    let close: (() => Promise<void>) | undefined;
    onTestFinished(async () => await close?.());

    // 目标还不存在也能开出观察：`watch` 解析出关闭函数，就是契约说的「观察已激活」。
    close = await fs.watch(target, changed, new AbortController().signal);
    expect(typeof close).toBe("function");

    // 目标出现 → 观察真的投递：走的是后端自己的「watcher 事件 → changed」那一段，只把事件源换成了轮询。
    await writeFile(absent, "hello\n", "utf8");
    await vi.waitFor(() => expect(changed).toHaveBeenCalled(), { timeout: POLL_MS * 40 });

    // 撤销：关掉之后再写不再投递。去掉这次 `close()`，下面的窗口里会多出一次投递 → 必红。
    await close();
    close = undefined;
    changed.mockClear();
    await writeFile(absent, "again\n", "utf8");
    await new Promise((settle) => setTimeout(settle, POLL_MS * 4));
    expect(changed).not.toHaveBeenCalled();
  });

  test("`watch` 的撤销先于注册：已中止的信号不开观察", async () => {
    const root = await mkdtemp(join(tmpdir(), "dsh-fs-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const fs = await boot();
    const target = await fs.resolve(join(root, "absent.txt"));
    const changed = vi.fn<(error?: Error) => void>();

    // 契约：`signal` 撤销的是**初始化**。已中止时连观察都不开出来，自然也不会投递。
    await expect(fs.watch(target, changed, AbortSignal.abort())).rejects.toThrow(/abort/i);
    expect(changed).not.toHaveBeenCalled();
  });
});
