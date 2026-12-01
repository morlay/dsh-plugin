// 子进程运行时契约：令牌按服务语义命名（上游注册名 `subprocess`）。
import type { SubprocessRuntime } from "@deepseek-ai/dsh-subprocess";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/client";

@Injectable({ name: "subprocess" })
export abstract class Subprocess {
  abstract readonly resolveExecutable: SubprocessRuntime["resolveExecutable"];

  abstract readonly terminalEnvironment: SubprocessRuntime["terminalEnvironment"];

  abstract readonly spawn: SubprocessRuntime["spawn"];

  abstract readonly spawnTerminal: SubprocessRuntime["spawnTerminal"];
}

/**
 * 覆盖守卫（严格）：上游 `SubprocessRuntime` 的每个成员都要有同名、同签名的对应项。
 *
 * 为什么不是 `implements`：上游那份是 cordis `Service` **类**（带私有成员），`implements` 会报
 * TS2720；也不能真 `extends`：它的构造函数会当场注册成 `subprocess` 服务，契约是**抽象面**。
 */
export type SubprocessCovered = AssertTrue<AssertCoveredStrict<SubprocessRuntime, Subprocess>>;
