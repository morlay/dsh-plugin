// `@RemoteGroup` / `@Remote` 的**出口名保持不变**（`./remote/decorators`）：装饰器本体住在契约面
// （`../contract/remote-decorators.ts`）。它是两端共用的词汇（浏览器半 `./client/remote` 与各包的端点面
// 都用它），而面入口纪律不许 `src/client/**` 自引 `@morlay/zephyr-app/remote/decorators`——
// 所以 home 在契约面，宿主面这一行只是出口转发。
export * from "../contract/remote-decorators.ts";
