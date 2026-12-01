// shell 执行器契约：令牌按服务语义命名（上游注册名 `shell`）。
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/client";
import { ShellExecutor as ShellExecutorService } from "@deepseek-ai/dsh-shell";

@Injectable({ name: "shell" })
export abstract class ShellExecutor {
  abstract readonly sandboxMode: ShellExecutorService["sandboxMode"];

  abstract readonly resolve: ShellExecutorService["resolve"];

  abstract readonly execute: ShellExecutorService["execute"];
}

/**
 * 覆盖守卫（严格）：上游 `ShellExecutor` 的每个成员都要有同名、同签名的对应项。
 *
 * 为什么不是 `implements`：上游那份是 cordis `Service` **类**（带私有成员），`implements` 会报
 * TS2720；也不能真 `extends`：它的构造函数会当场注册成 `shell` 服务，契约是**抽象面**。
 */
export type ShellExecutorCovered = AssertTrue<
  AssertCoveredStrict<ShellExecutorService, ShellExecutor>
>;
