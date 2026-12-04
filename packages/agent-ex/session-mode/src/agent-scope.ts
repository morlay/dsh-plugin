// 一个 agent 作用域 ctx 的**窄面**。
//
// 为什么需要这一层：上游 `Agent.ctx` 的类型面在本仓 program 里只剩一个空接口——cordis 的成员靠各处
// `declare module "@deepseek-ai/cordis"` 的增强挂上来，而 program 里那份 `@deepseek-ai/cordis` 不止一份
// （各包的 node_modules 里各一份），增强落在别的那一份上：`agent.ctx.tools` / `.systemPrompt` / `.on` /
// `.effect` 在类型上都读不到，运行期却都在（真机上它就是完整的那份 ctx）。
//
// 所以这里**校验一次**而不是整份断言：按本包用到的成员逐项判「在不在、是不是函数」，不齐就抛带信息的错；
// 调用点拿到的是判过的类型（`is AgentScope` 的类型守卫），断言不落到调用点。
import type { Agent } from "@morlay/dsh-agent/contract";
import type { SystemPrompt, ToolRegistry } from "@morlay/dsh-agent/contract";

/** 分节表的读口（`sections.get(name)`）：上游这一面只在运行期有，契约类上没有。 */
interface SectionTable {
  get(name: string): { readonly text?: unknown } | undefined;
}

/** 本包在 agent ctx 上用到的四个面（多了不判，少了就报）。 */
export interface AgentScope {
  readonly tools: Pick<ToolRegistry, "register" | "restrict" | "guard" | "setRoot">;

  readonly systemPrompt: Pick<
    SystemPrompt,
    "section" | "getSectionOrder" | "suppressRuntimeContext"
  > & { readonly sections?: SectionTable | undefined };

  /** 挂一条事件监听，返回撤销面（`prepend` 抢在别人前面）。 */
  // 监听者的参数表由订阅方给：`never[]` 是底类型，任何监听者都能传进来（不必为此引入两个一次性类型参数）。
  on(
    event: string,
    listener: (...args: never[]) => unknown,
    options?: boolean | { readonly prepend?: boolean },
  ): () => unknown;

  /** 把一个撤销动作挂在这个 ctx 的生命周期上。 */
  effect(body: () => () => void): () => unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** @param host - 待判的宿主。- @param names - 必须是函数的成员名。- @returns 都在为 `true`。 */
function hasMethods(host: unknown, names: readonly string[]): boolean {
  return isRecord(host) && names.every((name) => typeof host[name] === "function");
}

/**
 * 这个值是不是一个可用的 agent 作用域 ctx。
 * @param value - 待判的值（`agent.ctx`）。
 * @returns 本包用到的成员齐全为 `true`。
 */
export function isAgentScope(value: unknown): value is AgentScope {
  if (!isRecord(value)) return false;
  if (!hasMethods(value["tools"], ["register", "restrict", "guard", "setRoot"])) return false;
  const prompt = value["systemPrompt"];
  if (!hasMethods(prompt, ["section", "getSectionOrder", "suppressRuntimeContext"])) return false;
  const sections = isRecord(prompt) ? prompt["sections"] : undefined;
  if (sections !== undefined && !hasMethods(sections, ["get"])) return false;
  return typeof value["on"] === "function" && typeof value["effect"] === "function";
}

/**
 * 取一个 agent 的作用域 ctx（校验过的窄面）。
 * @param agent - 要读的那个 agent。
 * @returns 成员齐全的 ctx 视图。
 * @throws Error 缺成员时抛（说明是哪个会话）。
 */
export function agentScopeOf(agent: Agent): AgentScope {
  const value: unknown = agent.ctx;
  if (isAgentScope(value)) return value;
  throw new Error(
    `session-mode: 会话 ${agent.session.id} 的 agent ctx 缺少本行要用的成员` +
      "（tools.register / tools.restrict / tools.guard / tools.setRoot / systemPrompt.section / systemPrompt.getSectionOrder / systemPrompt.suppressRuntimeContext / on / effect）",
  );
}
