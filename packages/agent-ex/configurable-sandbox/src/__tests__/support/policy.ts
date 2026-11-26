// 真沙箱策略行：部署默认模式 + `workspace-write` 的兜底根。
//
// 以前这里的策略是替身（继承 `SandboxPolicy` 的那份）：`registerWritableRoot` 是空操作、`overrideOf`
// 恒 `undefined`、`resolve()` 返回常量——策略语义一次都没跑过（判据见 `.agents/standards/how-to-verify.md`）。
import { SandboxPolicyDefault } from "@morlay/dsh-sandbox";
import { provideSessionProjection } from "@morlay/dsh-session/server";
import type { ProviderEntry } from "@morlay/zephyr";

/**
 * 沙箱策略那一行（官方实现）。
 * @param workspaceRoot - `workspace-write` 的兜底根：没有会话 cwd 的调用按它划边界。
 * @returns providers 清单（直接展开即可）。
 */
export function policyOf(workspaceRoot: string): readonly ProviderEntry[] {
  return [
    // 策略要会话投影：会话级覆盖是它的一部分语义（以前那条语义被替身整个吃掉）。
    ...provideSessionProjection(),
    { provide: SandboxPolicyDefault, config: { mode: "workspace-write", workspaceRoot } },
  ];
}
