// 契约生成器：把上游的**服务面**投影成本仓的契约类。
//
// 与 `@local/typert-generator` 的边界：那个生成的是**上游的**产物（`lib/typert.*.ts`，zod schema + 反射），
// 写到 `vendor/**`；这里生成的是**我们的**契约（`src/{contract,endpoint}/*.ts`），写到 `packages/**`。
// 输入相同（上游源码），产物与写区完全不同——所以是两个包，不是一个。
//
// 输入三样：
//   1. `vendor/deepseek-harness/package-exports.json`（上游包有什么面、服务名与类型、brand）；
//   2. 分域映射（上游包 → 本仓包）；
//   3. 上游源码（`oxc-parser` 取真实类型——产物里的内联类型只有字符串，`AbortSignal` 这类对不上）。
//
// 输出四条规则：
//   A. `contextServices` 有条目 → `{name}.contract.ts`（host）/ `{name}.contract.client.ts`（client）
//   B. `hasRemoteFace` → `{组名}.endpoint.ts`
//   C. 有 brand 的 re-export（判据要求，不看是否有人用）
//   D. 两面的 `index.ts` 也生成（避免偏移）

export * from "./domains.ts";
export * from "./generate.ts";