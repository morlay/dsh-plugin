// `skills` 组的宿主实现：契约是 `endpoint/skills.endpoint.ts`。
// 上游 `sessionSkillCatalog` 由装配面提供（真机是 `provideApiSession()` 那行装的 `SessionController`
// 内部就 new 了它）；只装技能域的测试显式加 `SkillCatalogRow`。wire 注册归装载入口，本行只留 `ctx`。
import { SessionSkillCatalog } from "@morlay/dsh-conversation";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { SkillCatalogHost } from "@morlay/dsh-skill";
import { inject, type Context, type OnInit } from "@morlay/zephyr";
import { RemoteGroup } from "@morlay/zephyr-app/remote";
import {
  SkillEndpoint,
  type SkillListRequest,
  type SkillListValue,
} from "@morlay/dsh-skill/endpoint";

/** `skills` 组的宿主实现（组名沿契约基类取）。 */
@RemoteGroup()
export class SkillEndpointDefault extends SkillEndpoint implements OnInit {
  /** 适配行在场时（只装技能域的拓扑）直接用它的契约面。 */
  private readonly host = inject.optional(SkillCatalogHost);

  /** 行 ctx：调用时按名字取上游实例，装配顺序因此不影响。 */
  private ctx: Context | undefined;

  onInit(ctx: Context): void {
    this.ctx = ctx;
  }

  // 回**裸值**：`RemoteResult` 由桥与客户端面各包一层，宿主再包就是双包。失败是抛异常。
  override async list(request: SkillListRequest): Promise<SkillListValue> {
    return await this.catalog().list(
      { sessionId: SessionId(request.sessionId) },
      new AbortController().signal,
    );
  }

  /**
   * 取上游实例：调用时读，谁装、何时装都不影响。
   * @returns 上游 `SessionSkillCatalog`。
   */
  private catalog(): SessionSkillCatalog {
    // `ctx.get` 是本仓 `Context` 上的公开成员（按名字读 cordis store）；返回值是 `unknown`。
    const instance = this.host ?? this.ctx?.get("sessionSkillCatalog", false);
    // 返回的是 cordis 的 traceable Proxy：`instanceof` 会失败，所以按**用到的成员**判（`list` 可调用）。
    if (!isSkillCatalog(instance)) {
      throw new Error(
        "skills/list：装配面没有提供上游 `sessionSkillCatalog`（`provideApiSession()` 或 `SkillCatalogRow`）",
      );
    }
    return instance;
  }
}

/**
 * 判一个值是不是上游 `SessionSkillCatalog`（本行只用它的 `list`）。
 * @param value - `ctx.get("sessionSkillCatalog")` 的结果。
 * @returns 是不是上游那份目录面。
 */
function isSkillCatalog(value: unknown): value is SessionSkillCatalog {
  if (typeof value !== "object" || value === null) return false;
  return typeof Reflect.get(value, "list") === "function";
}