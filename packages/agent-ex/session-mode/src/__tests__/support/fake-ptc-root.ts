// PTC 根注册表的替身：条目只有 `run_code` 一条（上游 PTC 根就是这样），并写下 PTC 的判据 section
// （`tools:ptc-only`）。
//
// 上游 alpha.3 之后「执行器」这个概念没有了：PTC 是一个**根注册表**，装法是 `ctx.tools.setRoot(registry)`
// 而不是 `setExecutor({ describe(), execute(), sections })`；根不 include 注册项，所以 `ctx.tools.getAll()`
// 在这层只有 `run_code`，而要枚举注册项得读 `ctx.tools.registrations`（见 `support/context.ts`）。
import { defineTool, type ToolDefinition } from "@morlay/dsh-agent/contract";

/** 上游 PTC 的保留入口名。 */
export const RUN_CODE_NAME = "run_code";

/** PTC 在场的判据 section（上游 PTC 根注册表自己写的这一条）。 */
const PTC_ONLY_SECTION = {
  name: "tools:ptc-only",
  order: 0,
  interpolate: false,
  text: "`run_code` is the only tool you can call directly.",
};

/** `run_code` 的条目：PTC 根的全部条目就是这一条。 */
function runCodeEntry(): ToolDefinition {
  return defineTool({
    name: RUN_CODE_NAME,
    description: "运行程序",
    parameters: { code: { type: "string", required: true } },
    output: {
      schema: { type: "string" },
      render: (_args, value) => [{ type: "text", text: value }],
    },
    execute: async () => "ok",
  });
}

/** 装 PTC 根的那一层要的面（`ctx.tools` 与 `ctx.systemPrompt`）。 */
export type PtcScope = {
  readonly tools: { setRoot(registry: unknown): () => void };
  readonly systemPrompt: {
    section(value: { name: string; order: number; text: unknown }): () => void;
  };
};

/**
 * 在这一层装一个最小的 PTC 根注册表：条目只有 `run_code`，并写下 `tools:ptc-only`。
 *
 * @param scope - 装根的那一层（agent 或 preset 的 scope）。
 */
export function installPtcRoot(scope: PtcScope): void {
  const entry = runCodeEntry();
  scope.tools.setRoot({
    register: () => () => {},
    include: () => () => {},
    get: (name: string) => (name === RUN_CODE_NAME ? entry : undefined),
    getAll: () => [entry],
  });
  scope.systemPrompt.section(PTC_ONLY_SECTION);
}
