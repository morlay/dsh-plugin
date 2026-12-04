# 为什么 `zephyr-rdb` 有 `blob` 列类型

`blob` 是**唯一的二进制列**（SQLite `BLOB` / PostgreSQL `BYTEA`，读写类型 `Uint8Array`）。
加它的直接原因在能力层：会话事件表的 `f_data` 是整行 JSON 文本，用 TEXT 存时每一行的字节都落在 V8 堆里，
长会话读一次就把几百 MiB 钉在堆上；改成 `blob` 后同样的字节落在堆外（`external`），堆内只剩解析出来的对象图。

边界：它**不是给业务当文本用的**——要文本就用 `text`；也没有引入新的渲染分支（既有列的 DDL 一字未变）。
判据：`src/__tests__/blob-column.spec.ts`（两方言的 DDL + Uint8Array 逐字节往返）。
