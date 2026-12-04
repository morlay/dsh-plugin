// `@McpClient()`：下游直接声明一条 MCP 客户端行，不用再手写「基类 + static defaults + 令牌 + 装配清单」。
//
//   @McpClient({ name: "agent_desktop", command: "agent-desktop" })
//   @Injectable()
//   class AgentDesktopUse {}
//
// 装饰器返回一个新类（TC39 装饰器允许替换类）。那个类做四件事：
//   1. 继承上游 `mcp-client` 那一行（`fromCordis`），把 `tools` 交给它；
//   2. 令牌按名字派生（`InjectionToken(name)`）——两条行不会撞同一个令牌；
//   3. 配置按「默认值 → 行配置 → 上游 schema」解析（装配面 `configure` 改的就是它）；
//   4. 登记 `@Injectable({ token })`，装配器与 `app.get()` 都按令牌区分。
import * as McpClientPlugin from "@deepseek-ai/dsh-mcp-client";
import { inject, Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { ToolRegistry } from "@morlay/dsh-agent/contract";

/** 一条 MCP 客户端行的声明。 */
export interface McpClientOptions {
  /** MCP 的 `serverName`：工具名会带成 `mcp__<name>__<tool>`。 */
  readonly name: string;
  /** stdio 要起的命令（全局 bin 名，装没装由 PATH 决定）。 */
  readonly command: string;
  /** 命令参数（默认 `["mcp"]`）。 */
  readonly args?: readonly string[];
  /** 传输方式（默认 `stdio`）。 */
  readonly transport?: string;
}

/** 上游行的运行时形状（`fromCordis` 的产物）。 */
interface UpstreamRow {
  mount(ctx: Context, config: unknown, deps: Record<string, unknown>): Promise<void>;
}

type UpstreamCtor = new (config?: unknown) => object;

/**
 * 判据：值能不能当「上游行的构造面」用（`fromCordis` 的产物是类）。
 * @param value - `fromCordis(...)` 的结果。
 * @returns 能不能 `new`。
 */
function isUpstreamCtor(value: unknown): value is UpstreamCtor {
  return typeof value === "function";
}

/**
 * 取上游行的构造面。
 * @param value - `fromCordis(...)` 的结果。
 * @returns 构造面。
 * @throws 它不是类。
 */
function upstreamCtorOf(value: unknown): UpstreamCtor {
  if (!isUpstreamCtor(value)) throw new TypeError("[mcp-client] fromCordis 的产物不是构造面");
  return value;
}

/**
 * 判据：值是不是一张表（行配置的 patch）。
 * @param value - 候选值。
 * @returns 是不是表。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 上游 `Config` 的规范化入口（本层声明面比运行期窄：入参是外部形状，校验归它的 schema）。
 * @param input - 这一行的有效配置（默认值 ⊕ 行 patch）。
 * @returns 规范化后的配置。
 * @throws 上游没有 `Config` / 它的产物形状不对。
 */
function configOf(input: Record<string, unknown>): McpClientPlugin.Config {
  const normalize = typeof McpClientPlugin.Config === "function" ? McpClientPlugin.Config : undefined;
  if (normalize === undefined) throw new TypeError("[mcp-client] 上游没有 Config");
  const normalized = Reflect.apply(normalize, McpClientPlugin, [input]);
  if (!isPluginConfig(normalized)) throw new TypeError("[mcp-client] 上游 Config 的产物形状不对");
  return normalized;
}

/**
 * 判据：值能不能当上游的 `Config` 用（`transport` / `serverName` / `command` 在）。
 * @param value - 候选值。
 * @returns 能不能当配置面用。
 */
function isPluginConfig(value: unknown): value is McpClientPlugin.Config {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "transport") === "string" &&
    typeof Reflect.get(value, "serverName") === "string" &&
    typeof Reflect.get(value, "command") === "string"
  );
}

/**
 * 判据：值能不能当上游行用（`mount` 在）。
 * @param value - `fromCordis` 产物的实例。
 * @returns 能不能当上游行用。
 */
function isUpstreamRow(value: unknown): value is UpstreamRow {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "mount") === "function";
}

/**
 * 取上游行（借它的 `mount`）。
 * @param value - `fromCordis` 产物的实例。
 * @returns 上游行。
 * @throws 它没有 `mount`。
 */
function upstreamRowOf(value: unknown): UpstreamRow {
  if (!isUpstreamRow(value)) throw new TypeError("[mcp-client] 上游行没有 mount");
  return value;
}

/**
 * 装饰器换上去的类（`T` 的构造面 + 只读 `config`）。
 * @param value - 生成的类。
 * @returns 同一个类。
 * @throws 它不是构造面。
 */
function replacedRowOf<T extends abstract new (...args: never[]) => object>(
  value: unknown,
): T & (new (...args: never[]) => { readonly config: McpClientPlugin.Config }) {
  if (!isReplacedRow<T>(value)) throw new TypeError("[mcp-client] 生成的类不是构造面");
  return value;
}

/**
 * 判据：值能当替换后的类用（是构造函数）。
 * @param value - 候选值。
 * @returns 能不能 `new`。
 */
function isReplacedRow<T extends abstract new (...args: never[]) => object>(
  value: unknown,
): value is T & (new (...args: never[]) => { readonly config: McpClientPlugin.Config }) {
  return typeof value === "function";
}
/**
 * 声明一条 MCP 客户端行。
 * @param options - server 名与启动命令。
 * @returns 类装饰器（返回替换后的类）。
 */
export function McpClient<T extends abstract new (...args: never[]) => object>(
  options: McpClientOptions,
): (target: T) => T & (new (...args: never[]) => { readonly config: McpClientPlugin.Config }) {
  return (target) => {
    const Base = upstreamCtorOf(fromCordis(McpClientPlugin));

    // **组合**而不是继承：这一行的令牌是类**自身**（每个 `@McpClient(…)` 生成的类各是一个令牌），
    // 继承 `fromCordis` 的产物会继承它的令牌（所有 MCP 行挤在同一个上）。`mount` 从那个实例借。
    class McpClientRow {
      private readonly row = new Base();

      private readonly tools = inject(ToolRegistry);

      /** 这一行的有效配置。 */
      declare readonly config: McpClientPlugin.Config;

      constructor(rowConfig?: unknown) {
        const patch = isRecord(rowConfig) ? rowConfig : {};
        Object.defineProperty(this, "config", {
          value: configOf({
            transport: options.transport ?? "stdio",
            args: [...(options.args ?? ["mcp"])],
            serverName: options.name,
            command: options.command,
            ...patch,
          }),
          writable: false,
          enumerable: true,
        });
      }

      async onInit(ctx: Context): Promise<void> {
        // 上游按名字读 `tools`（`ctx.tools.register`）：用 deps 给，不注册进 cordis。
        await upstreamRowOf(this.row).mount(ctx, this.config, { tools: this.tools });
      }
    }

    // 名字先定再登记：`@Injectable()` 按类名派生服务名，动态类默认都叫 `McpClientRow`（会撞）。
    Object.defineProperty(McpClientRow, "name", { value: target.name });
    Injectable()(McpClientRow);
    return replacedRowOf<T>(McpClientRow);
  };
}