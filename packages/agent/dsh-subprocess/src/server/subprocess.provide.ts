import { provide } from "@morlay/zephyr";
import { SubprocessDefault } from "@morlay/dsh-subprocess";

/**
 * 子进程运行时的装配清单：一行 `SubprocessDefault`（上游 `LocalSubprocessRuntime` 的适配行）。
 *
 * 装配位置：**要在 `provideShell()` 之前**——shell 的执行器行读 `ctx.subprocess`。
 */
export const provideSubprocess = provide([SubprocessDefault]);
