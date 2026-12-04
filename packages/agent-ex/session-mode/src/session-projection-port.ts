// 上游 `sessionProjections` 注册表的**窄面**：本包只借它一件事——登记一个带客户端视图的投影单元、拿回读句柄。
//
// 为什么不直接用上游的 `register` 签名：它把「键必须在上游那张 `SessionProjectionMap` 里」写进了类型
// （键不上表时 `ProjectionDefinition.wire` 解析成 `never`，带视图的单元根本过不了类型检查）。本包的键
// 是自有的（`sessionMode` / `sessionModeEditable` / `agentPreset`），而上表要写
// `declare module "@deepseek-ai/dsh-session-projection/types"`——那要求本包能按名解析上游包，
// 扩展层不引上游（`packages/agent-ex/AGENTS.md` 红线②），加不了。于是这里把**运行期真用到的那一面**
// 写出来：校验过注册表确实有 `register`，定义的字段按上游的同名同形描述。
//
// 判据（为什么这不是换个说法的断言）：`wire` 与 `apply` 的形状由本文件声明，注册表在运行期只读这几个字段
// （`key` / `stateSchema` / `init` / `apply` / `wire.view` / `wire.viewSchema` / `stateVersion`），
// 与类型表无关；键冲突与版本号仍由上游自己校验并抛。
import type { SessionProjectionStore } from "@morlay/dsh-session/contract";
import type { ProjectionHandle, SessionHeader, SessionLogOffset } from "@morlay/dsh-session/contract";

/** 一条会话事件在本包里的读面：类型 + 数据（数据由读的一方自己收窄）。 */
export interface LoggedEvent {
  readonly type: string;
  readonly data: unknown;
}

/** 一份 schema 的读面：注册表只在检查点回填时 `parse` 一次。 */
export interface StateSchema<S> {
  parse(value: unknown): S;
}

/** 一个投影单元：本包用到的字段（与上游 `ProjectionDefinition` 同名同形）。 */
export interface UnitDefinition<S> {
  readonly key: string;
  readonly stateSchema: StateSchema<S>;
  init(header: SessionHeader, inheritedEventCount: SessionLogOffset): S;
  apply(state: S, event: LoggedEvent): S;
  readonly wire: {
    readonly viewSchema: StateSchema<unknown>;
    view(state: S): unknown;
  };
  readonly stateVersion: number;
}

/** 注册表上本包要的那一面：登记单元，返回读句柄。 */
export interface UnitRegistry {
  register<S>(definition: UnitDefinition<S>): Promise<ProjectionHandle<S>>;
}

function isUnitRegistry(value: unknown): value is UnitRegistry {
  return (
    typeof value === "object" &&
    value !== null &&
    "register" in value &&
    typeof value.register === "function"
  );
}

/**
 * 把注入进来的投影注册表看成它本来的那一面。
 * @param registrations - 注入的 `sessionProjections` 服务。
 * @returns 只认 `register` 的窄面。
 * @throws Error 这不是一个投影注册表时抛（`sessionProjections` 换过实现、或注入错了服务）。
 */
export function unitRegistryOf(registrations: SessionProjectionStore): UnitRegistry {
  const value: unknown = registrations;
  if (isUnitRegistry(value)) return value;
  throw new Error(
    "session-mode: 注入的 sessionProjections 没有 register；上游投影注册表换过实现（本行登记不了投影）",
  );
}
