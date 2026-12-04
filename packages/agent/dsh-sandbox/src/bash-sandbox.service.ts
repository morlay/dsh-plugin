// shell 执行器：上游 `SandboxBashExecutor` 经 `fromCordis` 接管。
import { SandboxBashExecutor } from "@deepseek-ai/dsh-bash-sandbox";
import { Injectable, inject, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { ShellExecutor } from "@morlay/dsh-shell";
import { Subprocess } from "@morlay/dsh-subprocess/contract";
import { Sandbox } from "@morlay/dsh-sandbox/contract";
import { SandboxPolicy } from "@morlay/dsh-sandbox/contract";

@Injectable()
export class BashSandbox extends fromCordis(ShellExecutor, SandboxBashExecutor) {
  subprocess = inject(Subprocess);

  sandbox = inject(Sandbox);

  sandboxPolicy = inject(SandboxPolicy);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, undefined, {
      subprocess: this.subprocess,
      sandbox: this.sandbox,
      sandboxPolicy: this.sandboxPolicy,
    });
  }
}