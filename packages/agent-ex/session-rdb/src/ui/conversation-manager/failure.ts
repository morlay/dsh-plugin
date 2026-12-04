// 宿主错误码 → 可读文案的唯一映射：查询状态的失败横幅与动作提示都用这一份。
//
// 字典给四档文案，这里只认码、不认文案：没有码的失败保留原文并交给字典的兜底档。
import type { SessionStoreFailure } from "@morlay/session-rdb/endpoint";
import { ConversationManagerRequestError } from "./conversation-manager.controller.ts";
import type { ConversationManagerTranslate } from "./locales.ts";

// 失败文案的来源（字典里那几档）。
export interface FailureCopy {
  readonly notArchived: string;
  readonly live: string;
  // 跨实例位点冲突：这个会话在别处运行（该先停掉那边再重试）。
  readonly concurrent: string;
  readonly missing: string;
  readonly importInvalidPackage: string;
  readonly importTooLarge: string;
  readonly importCancelled: string;
  readonly organizeCancelled: string;
  readonly other: (reason: string) => string;
}

// 从翻译座取出失败文案：调用方只构造一次（字典不变时这组文案也不变）。
export function failureCopy(t: ConversationManagerTranslate): FailureCopy {
  return {
    notArchived: t("failure.notArchived"),
    live: t("failure.live"),
    concurrent: t("failure.concurrent"),
    missing: t("failure.missing"),
    importInvalidPackage: t("failure.importInvalidPackage"),
    importTooLarge: t("failure.importTooLarge"),
    importCancelled: t("import.cancelled"),
    organizeCancelled: t("failure.organizeCancelled"),
    other: (reason) => t("failure.other", { reason }),
  };
}

// 码 → 文案（**部分**映射：没有专档的落兜底）。
//
// 表键是 `SessionStoreFailure` 的成员：写错一个码编译就红（这正是原来那句断言想守住的性质），
// 而这张表**同时**是「哪些码有专档」的运行期判据——不必把 `string` 断言成域码联合。
const COPY_OF: Readonly<Partial<Record<SessionStoreFailure, (copy: FailureCopy) => string>>> = {
  SESSION_NOT_ARCHIVED: (copy) => copy.notArchived,
  SESSION_LIVE: (copy) => copy.live,
  SESSION_CONCURRENT_WRITER: (copy) => copy.concurrent,
  SESSION_NOT_FOUND: (copy) => copy.missing,
  SESSION_IMPORT_INVALID_PACKAGE: (copy) => copy.importInvalidPackage,
  // 包里没有上游 format 的 artifact：对用户是同一件事（选的不是会话导出包）。
  SESSION_IMPORT_NO_ARTIFACT: (copy) => copy.importInvalidPackage,
  SESSION_IMPORT_TOO_LARGE: (copy) => copy.importTooLarge,
  // 取消不是失败：用户自己按的，文案只说结果（目标会话没动）。
  SESSION_IMPORT_CANCELLED: (copy) => copy.importCancelled,
  SESSION_ORGANIZE_CANCELLED: (copy) => copy.organizeCancelled,
};

// 这个码有专档文案吗？（集合就是这张表的键）
function hasCopy(code: string): code is SessionStoreFailure {
  return Object.hasOwn(COPY_OF, code);
}

// 一次失败的文案：有码按码分派，没有码保留原文。
export function failureText(error: unknown, copy: FailureCopy): string {
  const code = error instanceof ConversationManagerRequestError ? error.code : undefined;
  if (code !== undefined && hasCopy(code)) {
    const entry = COPY_OF[code];
    if (entry !== undefined) return entry(copy);
  }
  return copy.other(error instanceof Error ? error.message : String(error));
}
