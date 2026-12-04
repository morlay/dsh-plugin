// 注册项读口的桥接行：从 `tools` 契约面背后的上游实例上取那一份注册项表。
//
// 为什么需要一层：`ToolRegistry` 是**上游 `ctx.tools` 的投影契约**，投影里一条不多（红线④），所以
// `registrations` 不在它上面；而运行期那个实例（dsh 形态是上游行自己发布的服务，A 形态是 `fromCordis`
// 绑定的上游实例）本来就有这一位——补丁只是把它的可见性放开。
//
// 读不到就**当场抛出**：那说明 `vendor/patches/web-host-seams/tools-registrations-read.patch` 没打（或上游换掉了这一位）。
// 静默降级成空表会让模式白名单/黑名单失效而不报错，那是把缺失藏起来。
import type ToolRuntime from "@deepseek-ai/dsh-tools";
import { inject, Injectable } from "@morlay/zephyr";
import { ToolRegistrations } from "@morlay/dsh-agent/contract";
import { ToolRegistry } from "@morlay/dsh-agent/contract";

/**
 * 上游实例上的注册项表（投影契约不带这一位：按名字读、判过再用）。
 * @param tools - `tools` 契约面背后的实例。
 * @returns 注册项表，或 `undefined`（这一位不在了）。
 */
function registrationsOf(tools: unknown): RegistrationsHolder["registrations"] {
  const found = typeof tools === "object" && tools !== null
    ? Reflect.get(tools, "registrations")
    : undefined;
  return isRegistrations(found) ? found : undefined;
}

/**
 * 判据：值是注册项表（`get` / `getAll` 两个读口在）。
 * @param value - 候选值。
 * @returns 能不能当注册项表用。
 */
function isRegistrations(value: unknown): value is NonNullable<RegistrationsHolder["registrations"]> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "get") === "function" &&
    typeof Reflect.get(value, "getAll") === "function"
  );
}
/** 上游实例上那一面的读法（投影契约不带它，所以按这一层结构收窄）。 */
type RegistrationsHolder = { readonly registrations?: ToolRuntime["registrations"] };

@Injectable()
export class ToolRegistrationsDefault extends ToolRegistrations {
  private readonly tools = inject(ToolRegistry);

  readonly get: ToolRegistrations["get"] = (name, scope) => this.face().get(name, scope);

  readonly getAll: ToolRegistrations["getAll"] = (scope) => this.face().getAll(scope);

  private face(): ToolRuntime["registrations"] {
    const face = registrationsOf(this.tools);
    if (face === undefined) {
      throw new Error(
        "tools: 注册项读口不在（`vendor/patches/web-host-seams/tools-registrations-read.patch` 没打，或上游把 `ToolsService.registrations` 收回去了）",
      );
    }
    return face;
  }
}