import { provide } from "@morlay/zephyr";
import { FileUploadStoreDefault } from "../file-upload-store.service.ts";
import { FileUploadEndpointRow } from "./file-uploads.endpoint.ts";

// `remote.fileUploads` 的 descriptor 与注册都在端点行的 `@RemoteGroup` 上（由装载入口统一读）。
export const provideUpload = provide([FileUploadStoreDefault, FileUploadEndpointRow]);