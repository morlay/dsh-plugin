// 上游 **cordis 事件面**的窄面。
//
// `ctx.waterfall(...)` / `ctx.reflect.provide(...)` 这些成员靠 `declare module` 的增强挂上来；本 program 里
// 根 ctx 的类型面只吃到 `./context.ts` 那一批，事件方法因此读不到类型，而运行期它们都在（瀑布就是 spec
// 要打的那条路）。于是这里按用得着的成员校验一次再交出去，调用点不再断言。
import { isRecord } from "../../record.ts";

/** 事件面：派发一条瀑布（最后一参是 `next`），以及按名字发布服务。 */
export interface EventBus {
  waterfall<R>(event: string, ...args: unknown[]): R;
  /** 按名字发布一个服务（`ctx.reflect.provide`）。 */
  readonly reflect: { provide(name: string, value: unknown): void };
}

function isEventBus(value: unknown): value is EventBus {
  return (
    isRecord(value) &&
    typeof value["waterfall"] === "function" &&
    isRecord(value["reflect"]) &&
    typeof value["reflect"]["provide"] === "function"
  );
}

/**
 * 把根 ctx 看成它的事件面。
 * @param value - 根 ctx（或任何要派发瀑布的东西）。
 * @returns 事件面。
 * @throws Error 缺成员时抛（上游事件面不在）。
 */
export function eventBusOf(value: unknown): EventBus {
  if (isEventBus(value)) return value;
  throw new Error("session-mode 测试装配：ctx 上没有事件面（waterfall / reflect.provide）");
}
