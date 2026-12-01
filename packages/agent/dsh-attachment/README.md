# @morlay/dsh-attachment

附件存储后端：会话里的图片与文件在此落盘、回读。存储根是**部署的数据根**（`AppEnv.dataDir`）下的 `attachments/v1`，不读进程环境。

## 用法

- 导出：`AttachmentStore` 契约（上游 `attachments` 服务的令牌）与 `AttachmentStoreDefault`。
- 装配：`provideAttachment()` 即可——home 由这一行从 `AppEnv.dataDir` 取，装配面不必再写一遍。
- 另指一处（用例的临时目录）：`provideAttachment(configure(AttachmentStoreDefault, { dshHome }))`。

## 设计

包内子域怎么分、契约与行各放哪，见[包内子域拆分与注册抽象](../.agents/designs/20261028-包内子域拆分与注册抽象.md)。
