// 文件系统契约：令牌按服务语义命名（上游注册名 `fs`）。
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/client";
import { FileSystem as FileSystemService } from "@deepseek-ai/dsh-fs";

// 能力词汇：文件面的失败类型与那一行的配置形状。消费方要 `instanceof FsError` 分派、要按 Config
// 配一行 fs 时从这里取，不必自己去引 `@deepseek-ai/dsh-fs` / `-fs-local`。
/** 文件操作的失败（带码的 `HarnessError`），消费方按它分派。 */
export { FsError } from "@deepseek-ai/dsh-fs";
/** 上游 fs 行（`LocalFileSystem`）的配置形状；装配面 `configure(...)` 时按它填。 */
export type { Config as FileSystemConfig } from "@deepseek-ai/dsh-fs-local";

// 令牌只承载语义，成员由上面那份 `Pick` 合并进来（同一组签名只写一遍）。
@Injectable({ name: "fs" })
export abstract class FileSystem {
  abstract readonly watch: FileSystemService["watch"];

  abstract readonly sandboxMode: FileSystemService["sandboxMode"];

  abstract readonly resolve: FileSystemService["resolve"];

  abstract readonly processPath: FileSystemService["processPath"];

  abstract readonly processPathFromHostPath: FileSystemService["processPathFromHostPath"];

  abstract readonly fileUrl: FileSystemService["fileUrl"];

  abstract readonly contains: FileSystemService["contains"];

  abstract readonly stat: FileSystemService["stat"];

  abstract readonly lstat: FileSystemService["lstat"];

  abstract readonly readText: FileSystemService["readText"];

  abstract readonly streamText: FileSystemService["streamText"];

  abstract readonly readBytes: FileSystemService["readBytes"];

  abstract readonly readByteRange: FileSystemService["readByteRange"];

  abstract readonly listDir: FileSystemService["listDir"];

  /** 按补丁改文件（上游新增的三条写面：改、删、移）。 */
  abstract readonly patchText: FileSystemService["patchText"];

  abstract readonly deleteFile: FileSystemService["deleteFile"];

  abstract readonly moveFile: FileSystemService["moveFile"];

  abstract readonly writeText: FileSystemService["writeText"];

  /** 整块写字节（上游 alpha.3 新增的写面）。 */
  abstract readonly writeBytes: FileSystemService["writeBytes"];

  abstract readonly editText: FileSystemService["editText"];
}

/**
 * 覆盖守卫（严格）：上游 `FileSystem` 的每个成员都要有同名、同签名的对应项。
 *
 * 为什么不是 `implements`：上游那份是 cordis `Service` **类**（带私有成员），`implements` 会报
 * TS2720（"Did you mean to extend … and inherit its members as a subclass?"）。也不能真 `extends`：
 * 它的构造函数 `super(ctx, 'fs')` 会当场 `ctx.reflect.provide` 注册自己——契约是**抽象面**，
 * 一被 new 就变成第二个 `fs` 服务；且 `sandboxMode` 在上游是 accessor、契约里是属性，`extends` 报 TS2610。
 * 签名守卫在这里等价：漏成员或签名对不上，编译期都会报出成员名（诊断的第二行）。
 */
export type FileSystemCovered = AssertTrue<AssertCoveredStrict<FileSystemService, FileSystem>>;
