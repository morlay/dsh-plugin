// 测试里用的 **cordis 根 ctx 的类型面**。
//
// 运行时它就是 `bootstrapApplication` 回来的 `App.ctx`（真 cordis 根 ctx）；这里的交叉只是补上
// vendor 的模块增强在本仓 TS program 里看不到的那几个服务属性（`ctx.sessionModes` 等）。
//
// 别名一律写**契约类的类型**（`SessionMode` / `ContextAssembler` / `AgentDirectory` / `AgentLoop` /
// `SystemPrompt`），不在这里手抄一份窄接口：手抄的那份一漂，读到的字段就成了 `unknown`。
import type { Context as CordisContext } from "@morlay/zephyr";
import type { AgentDirectory, SystemPrompt } from "@morlay/dsh-agent/contract";
// `createScope` 是包根上的**值**：这里只要它的类型，用 `typeof import(…)` 的纯类型写法取（不建运行期绑定）。
type CreateScope = typeof import("@morlay/dsh-agent")["createScope"];
import { AgentLoop } from "@morlay/dsh-agent-loop/contract";
import type { ContextAssembler } from "../../contract/context-assembler.contract.ts";
import type { SessionMode } from "../../contract/session-mode.contract.ts";
import { isRecord } from "../../record.ts";

/** 测试用的根 ctx：cordis 的完整面 + 本包与相邻域按别名读的那几个服务。 */
export type TestContext = CordisContext & {
  /** 按服务名读（cordis 的服务表）。 */
  get(name: string, strict?: boolean): unknown;
  /** 按名字发一个服务。 */
  provide(name: string, value: unknown): void;
  readonly sessionModes: SessionMode;
  readonly contextAssembler: ContextAssembler;
  /** 系统提示词服务：本包只用这几面（`sections` 不在契约类上，按运行期形状另读）。 */
  readonly systemPrompt: Pick<SystemPrompt, "section" | "getSectionOrder" | "context" | "assemble">;
  // `ctx.tools` 不在这里重声明：上游 `@deepseek-ai/dsh-tools` 的模块增强（`interface Context { tools: ToolsService }`）
  // 在本仓 program 里是可见的，重声明只会与它求交成 `never`。注册项读口 `ctx.tools.registrations` 来自
  // `vendor/patches/web-host-seams/tools-registrations-read.patch`（上游原本是 `private`）：PTC 根不 include 注册项，
  // `getAll()` 在 PTC 下只有 `run_code`，要枚举注册项只能读它。
  readonly agents: Pick<AgentDirectory, "create" | "resume">;
  readonly agentLoop: Pick<AgentLoop, "create" | "createAgent">;
};

/** 这次装配装没装那两行（`false` = 剔除了，别名服务因此不在 ctx 上）。 */
/** 一个 scope ctx（`createScope` 的产物）：上游 cordis 的根 ctx，服务增强都挂在它上面。 */
export type ScopeContext = ReturnType<CreateScope>["ctx"];

/**
 * 把一个 ctx 交成本仓的 `Context` 面。
 *
 * 为什么要这一步：cordis 的方法混入（`plugin` / `on` / `effect`）与 `logger` / `reflect` 只在
 * `@morlay/zephyr` 的 `Context` 上声明得全，而 `createScope` 交出来的是上游 cordis 的 `Context`
 * （同一个运行期对象，类型面少几个成员）。这里按**用得着的成员**校验一次，调用点不再断言。
 * @param value - 待判的 ctx（scope ctx、子 ctx）。
 * @returns 同一个 ctx 的完整面。
 * @throws Error 缺成员时抛（说明缺的是哪一类）。
 */
export function contextFaceOf(value: unknown): CordisContext {
  if (isCordisContext(value)) return value;
  throw new Error(
    "session-mode 测试装配：这个 ctx 不是 cordis 的完整面（缺 get / provide / on / effect / extend / plugin / tools / systemPrompt）",
  );
}

function isCordisContext(value: unknown): value is CordisContext {
  if (!isRecord(value)) return false;
  // cordis 的根 ctx 该有的面：按名字读 / 发服务、事件面、子 ctx、登记效应。
  for (const name of ["get", "provide", "on", "effect", "extend", "plugin"]) {
    if (typeof value[name] !== "function") return false;
  }
  return isRecord(value["tools"]) && isRecord(value["systemPrompt"]);
}

export interface MountedRows {
  readonly modes?: unknown;
  readonly assembler?: unknown;
}

/**
 * 把装配回来的根 ctx 交成测试用的类型面。
 *
 * 别名服务由装配清单装上来，所以按**用得着的成员**校验一次（`false` 剔掉的那几行不要求）：
 * 缺了就是清单与用例说的不是一回事，这里早报比后面拿 `undefined` 晚炸清楚。
 * @param ctx - `bootstrapApplication` 回来的根 ctx。
 * @param rows - 这次装配传进去的行开关（`modes` / `assembler`）。
 * @returns 带别名服务的同一个 ctx。
 * @throws Error 别名服务不在时抛（说明是哪一个面）。
 */
export function testContextOf(ctx: unknown, rows: MountedRows = {}): TestContext {
  const value: unknown = ctx;
  if (!isTestContext(value, rows)) {
    throw new Error(
      "session-mode 测试装配：根 ctx 上缺少本包按别名读的服务（见 support/session-mode-providers.ts 的清单）",
    );
  }
  return value;
}

function isTestContext(value: unknown, rows: MountedRows): value is TestContext {
  if (!isCordisContext(value)) return false;
  const expected = [
    ...(rows.modes === false ? [] : ["sessionModes"]),
    ...(rows.assembler === false ? [] : ["contextAssembler"]),
    "tools",
    "sessionProjections",
    "systemPrompt",
    "agents",
    "agentLoop",
  ];
  return expected.every((name) => isRecord(Reflect.get(value, name)));
}
