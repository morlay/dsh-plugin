// 后台任务契约：令牌按服务语义命名（上游注册名 `jobs`）。
import type JobRegistryService from "@deepseek-ai/dsh-jobs";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/client";

@Injectable({ name: "jobs" })
export abstract class JobRegistry {
  abstract readonly list: JobRegistryService["list"];

  abstract readonly get: JobRegistryService["get"];

  abstract readonly start: JobRegistryService["start"];

  abstract readonly attachController: JobRegistryService["attachController"];

  abstract readonly events: JobRegistryService["events"];

  abstract readonly kill: JobRegistryService["kill"];

  abstract readonly read: JobRegistryService["read"];

  abstract readonly readAt: JobRegistryService["readAt"];

  abstract readonly remove: JobRegistryService["remove"];

  abstract readonly wait: JobRegistryService["wait"];
}

/**
 * 覆盖守卫（严格）：上游 `JobRegistry` 的每个成员都要有同名、同签名的对应项。
 *
 * 为什么不是 `implements`：上游那份是 cordis `Service` **类**（带私有成员），`implements` 会报
 * TS2720；也不能真 `extends`：它的构造函数会当场注册成 `jobs` 服务，契约是**抽象面**。
 */
export type JobRegistryCovered = AssertTrue<AssertCoveredStrict<JobRegistryService, JobRegistry>>;
