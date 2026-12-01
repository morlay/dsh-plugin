import { provide } from "@morlay/zephyr";
import { AttachmentStoreDefault } from "./attachment-store.service.ts";

/** 附件后端的行配置：`dshHome` 省略时由 `AppEnv.dataDir` 给（见 `AttachmentStoreDefault.onInit`）。 */
export interface AttachmentConfig {
  readonly dshHome: string;
}

/**
 * 附件后端：home 取 `AppEnv.dataDir`，装配面不必为它再写一遍。
 *
 * 要另指一处（用例的临时目录）：`provideAttachment(configure(AttachmentStoreDefault, { dshHome }))`。
 */
export const provideAttachment = provide([AttachmentStoreDefault]);
