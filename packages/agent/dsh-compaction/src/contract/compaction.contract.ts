// 压缩引擎契约：令牌按服务语义命名（上游注册名 `compaction`）。
import type { CompactionEngine } from "@deepseek-ai/dsh-compaction";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/client";

@Injectable({ name: "compaction" })
export abstract class Compaction {
  abstract readonly compactIfNeeded: CompactionEngine["compactIfNeeded"];

  abstract readonly compactNow: CompactionEngine["compactNow"];

  abstract readonly compactRegion: CompactionEngine["compactRegion"];
}

/**
 * 覆盖守卫（严格）：上游 `CompactionEngine` 的每个成员都要有同名、同签名的对应项。
 *
 * 为什么不是 `implements`：上游那份是 cordis `Service` **类**（带私有成员），`implements` 会报
 * TS2720；也不能真 `extends`：它的构造函数 `super(ctx, 'compaction')` 会当场注册自己，
 * 契约是**抽象面**，一被 new 就成了第二个 `compaction` 服务。
 */
export type CompactionCovered = AssertTrue<AssertCoveredStrict<CompactionEngine, Compaction>>;
