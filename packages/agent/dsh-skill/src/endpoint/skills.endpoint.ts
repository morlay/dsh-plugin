// `skills` 这一组的**跨端契约**：组名、方法名与 wire 的形参 / 应答类型。
//
// 上游真源：`vendor/deepseek-harness/packages/api/session-controller/src/skill-catalog.ts:36`
// （`SessionSkillCatalog`，namespace `skills`）：`list(request, signal): Promise<SkillListValue>`——
// 位置形参、裸值。类型全部取上游 `.../session-controller/types.ts`（`SkillEntry` / `SkillListRequest` /
// `SkillListValue`），不手抄。
import type { AssertCoveredStrict, AssertTrue, AssertWireFace } from "@morlay/zephyr-app/client";
import type { AsyncReturn, DropParam } from "@morlay/zephyr-app/typert";
// 上游 `dsh-api-session-controller` 那面的本地承载者是会话域：形状与服务类都从它的出口取。
import type { SessionSkillCatalog as SkillCatalogHost } from "@morlay/dsh-session/contract";
import type { SkillListRequest, SkillListValue } from "@morlay/dsh-session/contract";
import { RemoteGroup, RemoteMethod, groupNameOf } from "@morlay/zephyr-app/remote";

export type {
  SkillEntry,
  SkillListRequest,
  SkillListValue,
} from "@morlay/dsh-session/contract";

/**
 * 组名（`skills`）：唯一 home 是契约类上的 `@RemoteGroup({ name })`。
 * @returns wire 组名。
 * @throws 契约类漏了装饰器（装配期就该发现，而不是把空组名塞进 deps）。
 */
export function skillsGroupName(): string {
  return groupNameOf(SkillEndpoint);
}

/** `skills` 组：一个会话的可见技能清单。 */
@RemoteGroup({ name: "skills" })
export class SkillEndpoint {
  /**
   * 列出一个会话可见的用户可调用技能（不加载技能正文）。
   * @param _request - 目标会话（wire 名 `request`）。
   * @returns 技能清单。
   */
  @RemoteMethod({ parameters: ["request"] })
  async list(_request: SkillListRequest): Promise<SkillListValue> {
    throw new Error("skills/list：契约类未实现（宿主侧要在子类里实现它）");
  }
}

/**
 * 覆盖守卫：契约对上**宿主类** `SessionSkillCatalog` 的 wire 面。
 *
 * 投影两步：`DropParam`（末尾 `signal` 走 cancellation）→ `AsyncReturn`（异步化；本组无 lookup 形参）。
 */
/**
 * 上游 `skills` 这一组的 `@Remote` 方法名（**唯一一处声明**）。
 *
 * 为什么要有这个联合：直接在 `Pick` 里写字面量时，「上游多一个 `@Remote`」不会红——`Pick` 只挑
 * 已知的那几个（`subagents/selectModelByUser` 就是这么漏成 404 的）。三份清单要对上：
 * 1. 上游真多一个方法 → `zephyr-app` 的 `__tests__/remote-contract-methods.spec.ts` 的运行期枚举红；
 * 2. 加进联合却没实现（或签名不对）→ 下面的覆盖守卫编译期红；
 * 3. 加进契约类却没进联合 → 末尾的反方向守卫编译期红。
 */

export type SkillsRemoteMethods = "list";

type SkillWire = AsyncReturn<DropParam<SkillCatalogHost, AbortSignal>>;

export type SkillEndpointCovered = AssertTrue<
  AssertWireFace<Pick<SkillWire, SkillsRemoteMethods>, Pick<SkillEndpoint, SkillsRemoteMethods>>
>;

/**
 * 反方向：契约类的每个成员都必须在 {@link SkillsRemoteMethods} 里。
 *
 * 少了这一条，往契约类上加方法却不把它放进联合，就会**绕开**上面的守卫（`Pick` 看不到它）。
 */
export type SkillsMethodsDeclared = AssertTrue<
  AssertCoveredStrict<SkillEndpoint, Pick<SkillEndpoint, SkillsRemoteMethods>>
>;
