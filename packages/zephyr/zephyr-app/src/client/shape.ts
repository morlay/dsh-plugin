// 外部形状的读口——**值面在契约面**（`../contract/shape.ts`）。
//
// 为什么实现挪进 contract：`@RemoteGroup` / `@Remote` 是**两端共用**的词汇，装饰器本体因此住在契约面
// （`src/contract/remote-decorators.ts`），而它读反射要用这里的几条判据。契约面只许引 `./` 与
// `/contract` 出口，所以读口跟着它一起进契约面；浏览器面的相对引用（`../shape.ts` 等几十处）经这一行
// 转发，不必逐个改路径——`client → contract` 是面矩阵允许的那条边。
export * from "../contract/shape.ts";
