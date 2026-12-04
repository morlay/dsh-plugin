import { provide } from "@morlay/zephyr";
import { ShellEnvDefault } from "@morlay/dsh-shell";
import { TerminalDefault } from "./terminal.service.ts";
import { TerminalEndpointRow } from "./terminal.endpoint.ts";

/**
 * shell 环境：**纯注册表**（`ShellEnv`），无部署值。
 *
 * **不带 subprocess**：那是独立域（`@morlay/dsh-subprocess` 的 `provideSubprocess()`）。
 * 装配面要起进程时两行都装，且 subprocess 在前（shell 的执行器读 `ctx.subprocess`）。
 */
export const provideShell = provide([ShellEnvDefault]);

/**
 * 宿主终端：**单独一份清单**，两行各管一件事。
 *
 * - `TerminalDefault`（`server/terminal.service.ts`）：把上游 `TerminalController` 装起来（host 能力），
 *   它要 `sandboxPolicy` / `workingDirectory` / `typert`；
 * - `TerminalEndpointRow`（`server/terminal.endpoint.ts`）：把 `terminal/*` 的调用描述登记给网关
 *   （`MuxServer` 靠它判流式，缺了终端卡在「正在启动…」）。
 *
 * **不能与 `provideShell()` 合并**：`TerminalDefault` 构造期（`super(ctx, name)` 当场）就做注入检查，
 * 必须排在 `sandboxPolicy` / `workingDirectory` 的提供者**之后**；而 `provideShell()` 被大量「只跑子进程」
 * 的装配用在最前面。两者顺序不同段。
 */
export const provideTerminal = provide([TerminalDefault, TerminalEndpointRow]);
