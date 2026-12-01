// 沙箱提供者契约：令牌按服务语义命名（上游注册名 `sandbox`）。
//
// 上游插件按 `ctx.sandbox.<member>` 取用，注入的类型是抽象基类 `SandboxProvider`，
// 所以覆盖守卫对着它核（实现是 `LocalSandboxProvider`，但面以基类为准）。
import { SandboxProvider } from "@deepseek-ai/dsh-sandbox";

/** 能力词汇：一次受限执行要的 argv（程序 + 参数 + cwd），是 `confine` 的入参。 */
export type { ConfinedArgv } from "@deepseek-ai/dsh-sandbox";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/client";

@Injectable({ name: "sandbox" })
export abstract class Sandbox {
  abstract readonly confine: SandboxProvider["confine"];
}

/**
 * 覆盖守卫（严格）：上游 `SandboxProvider` 的每个成员都要有同名、同签名的对应项。
 *
 * 为什么不是 `implements`：上游那份是 cordis `Service` **类**（带私有成员），`implements` 会报
 * TS2720；也不能真 `extends`：它的构造函数 `super(ctx, 'sandbox')` 会当场注册自己，
 * 契约是**抽象面**，一被 new 就成了第二个 `sandbox` 服务。
 */
export type SandboxCovered = AssertTrue<AssertCoveredStrict<SandboxProvider, Sandbox>>;
