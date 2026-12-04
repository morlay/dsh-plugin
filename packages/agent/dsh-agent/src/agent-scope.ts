// per-agent 装配的**读面**（宿主侧）：这个 ctx 属于哪个 agent。
//
// 声明与令牌在契约面（`contract/agent-scope.ts`）：`@AgentScoped()` / `AgentScopedRows` 两端共用，
// 所以 home 在那里；这里反过来转出它们（`root → contract` 是面矩阵允许的那条边）。
// `agentOfScope` 留在包根：它要上游 `scopeOf` 的**运行期值**，契约面不引上游值（判据 B）。
import type { Agent } from "@deepseek-ai/dsh-agent";
import { scopeOf } from "@deepseek-ai/dsh-scope";
import type { Context } from "@morlay/zephyr";

export { AgentScoped, AgentScopedRows, AgentScopedRowsDefault } from "@morlay/dsh-agent/contract";

/**
 * 行 ctx → `scopeOf` 收的 ctx。
 *
 * 我们的 `Context` 就是 cordis ctx 的加宽面（`extends CordisContext`），所以这里只判一次「是不是对象」；
 * 类型名不用上游的：cordis 的唯一本地承载者是 `@morlay/zephyr`，各域不直连它。
 * @param ctx - 行 ctx。
 * @returns 同一个 ctx。
 * @throws 它不是对象。
 */
function cordisCtxOf(ctx: Context): Context {
  if (typeof ctx !== "object" || ctx === null) throw new TypeError("[dsh-agent] 行 ctx 不是对象");
  return ctx;
}

/**
 * 这个 ctx 属于哪个 agent。
 *
 * agent 的 scope 键**就是 agent 本身**（上游 `createScope(loopCtx, agent)`），所以按 agent 装配的行
 * 在自己的 `onInit(ctx)` 里就能拿到它——不需要框架把 agent 显式传进来，也不需要按名字读。
 * @param ctx - 行 ctx（per-agent 行拿到的是这个 agent 的 scope 里的 ctx）。
 * @returns agent，或 `undefined`（不在任何 agent 的 scope 里）。
 */
export function agentOfScope(ctx: Context): Agent | undefined {
  // 向上收窄一次：`scopeOf` 的类型是 `object | undefined`，运行期就是那个 agent。
  return agentOf(scopeOf(cordisCtxOf(ctx)));
}

/**
 * 判据：值是不是 agent（`scopeOf` 给的是 `object | undefined`）。
 * @param value - `scopeOf` 的结果。
 * @returns 能不能当 `Agent` 用。
 */
function isAgent(value: unknown): value is Agent {
  return typeof value === "object" && value !== null;
}

/**
 * 取 scope 面上的 agent。
 * @param value - `scopeOf` 的结果。
 * @returns agent，或 `undefined`（这个 scope 不是 agent 的）。
 */
function agentOf(value: unknown): Agent | undefined {
  return isAgent(value) ? value : undefined;
}