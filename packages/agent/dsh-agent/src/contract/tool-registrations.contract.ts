// 注册项读口的契约（**我们自己的**，不是上游投影）：枚举「这个作用域注册了哪些工具」。
//
// 上游 alpha.3 之后 `ctx.tools` 只回答**根注册表**的条目：native 根给出该作用域的注册项，PTC 根只有
// `run_code` 一条（上游原话：「`ctx.tools` 上没有任何 API 能列出 PTC 根注册表的绑定」）。而模式白名单/
// 黑名单要靠注册项收窄程序绑定，读不到它们，收窄就是**静默失效**。
//
// 上游自己留着那份数据（`ToolsService.registrations`，形状恰好是 `Pick<ToolRegistry,'get'|'getAll'>`），
// 只是没开读口：`vendor/patches/web-host-seams/tools-registrations-read.patch` 把它的可见性从 `private` 放成 `readonly`。
// 本契约是那条补丁在**我们这侧**的门面——独立 `@Injectable`，由 `ToolRegistrationsDefault` 桥接；
// 不往 `ToolRegistry` 投影契约上加成员（投影契约「一条不多」）。
//
// 销账条件：上游自己开公开读口时，删补丁、把本契约的成员直接取 `ToolRuntime["registrations"]`
// 换成上游的公开面（或整个删掉，改由消费方读上游那一面）。
import type ToolRuntime from "@deepseek-ai/dsh-tools";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/client";

/** 上游注册项读口的形状（补丁放开的那一位）。 */
type RegistrationsRead = ToolRuntime["registrations"];

@Injectable()
export abstract class ToolRegistrations {
  /** 解析一个名字在该作用域下的注册定义（被近层遮蔽或已被黑名单排除时是 `undefined`）。 */
  abstract readonly get: RegistrationsRead["get"];

  /** 该作用域可见的注册定义（不含根注册表的选择：PTC 根下也是这一份）。 */
  abstract readonly getAll: RegistrationsRead["getAll"];
}

/**
 * 覆盖守卫（严格）：上游那一面的每个成员都要有同名、同签名的对应项。
 *
 * 上游把 `registrations` 收回去（或换个形状）时，这里与 `ToolRegistrationsDefault` 的读取一起变红——
 * 那时才该动补丁，而不是让消费方读到一个空壳。
 */
export type ToolRegistrationsCovered = AssertTrue<
  AssertCoveredStrict<RegistrationsRead, ToolRegistrations>
>;
