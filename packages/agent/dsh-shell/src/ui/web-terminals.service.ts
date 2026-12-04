// `webTerminals` 的**实现行**：建上游 `api/terminal-controller` client 半的 `ClientTerminals`。
//
// 上游那个包没有 apply——`ClientTerminals` 就是个 `Service` 子类，要有人 `new` 出来
// （构造里 `super(ctx, 'webTerminals')`）。整条链只有右栏的终端 tab 用它。
//
// 契约在 `contract/web-terminals.contract.ts`（`WebTerminals`），本行兑现它。**实现留在 `ui/`**：
// 它注入 `TerminalEndpointClient`（客户端形态），放包根会反过来触 `root → ui` 那条红线。
import type { TerminalRemote } from "@deepseek-ai/dsh-api-terminal-controller/client";
import { ClientTerminals } from "@deepseek-ai/dsh-api-terminal-controller/client";
import { inject, Injectable, type Context, type OnInit } from "@morlay/zephyr";
import { WebTerminals } from "@morlay/dsh-shell/contract";
import { Remote } from "@morlay/zephyr-app/client";
import { remoteNamespaceOf } from "@morlay/zephyr-app/client/remote";

/**
 * 判一个值是不是上游 `terminal` 的客户端面（整面是方法）。
 * @param value - `remote.terminal` 交回的值。
 * @returns 是则为 true。
 */
function isTerminalRemote(value: unknown): value is TerminalRemote {
  if (typeof value !== "object" || value === null) return false;
  const methods = Object.values(value);
  return methods.length > 0 && methods.every((method) => typeof method === "function");
}


/**
 * `webTerminals` 的实现行（契约在 `contract/web-terminals.contract.ts`）。
 *
 * 留在 `ui/` 是因为它注入 `TerminalEndpointClient`——那是客户端形态，放包根会反过来触 `root → ui`。
 */
@Injectable()
export class WebTerminalsDefault extends WebTerminals implements OnInit {
  /** 上游组的注册表（`remote.terminal` 由 `$mount` 在它上面登记）。契约，不是实现类。 */
  private readonly remote = inject(Remote);
  /**
   * 这一组的调用面（`remote.terminal`）。
   *
   * **不注入 `TerminalEndpointClient`**：那是客户端形态（实现类），注入它等于把「谁实现的」写死在
   * 消费方。这里按组名取已挂载的那一面——`TerminalEndpointClient.onInit` 的 `$mount` 让它存在。
   * @returns 上游 `TerminalRemote` 面。
   * @throws 那一面还没挂上。
   */
  private faceOf(): TerminalRemote {
    const face = remoteNamespaceOf(this.remote, "terminal");
    if (!isTerminalRemote(face)) {
      throw new Error(
        "terminal 那组 remote 没挂上：提供 TerminalEndpointClient（它的 onInit 负责挂载）",
      );
    }
    return face;
  }

  /** `onInit` 里建出来的 `webTerminals`（上游按这个名字读它，见 `SidebarTerminalSlots` 的 deps）。 */
  private webTerminals: ClientTerminals | undefined;

  /**
   * 建好的 `webTerminals`。
   *
   * `onInit` 之后才有：装配顺序（`TerminalEndpointClient` → 本行 → `SidebarTerminalSlots`）保证消费方
   * 读到时它已经在了；不在就抛，不让 `undefined` 漂到上游去。
   * @returns 终端视图与进程清理面。
   */
  get terminals(): ClientTerminals {
    if (this.webTerminals === undefined) {
      throw new Error("WebTerminalsDefault.onInit 还没跑：装配顺序里本行排在了消费方之后");
    }
    return this.webTerminals;
  }

  /**
   * 建 `webTerminals`（上游 client 半的入口实例）。
   * @param ctx - 本行 ctx：服务随本行卸载（`super(ctx, 'webTerminals')` 注册在它上面）。
   * @returns 装配完成。
   */
  async onInit(ctx: Context): Promise<void> {
    // 时序守卫：那一面由 `TerminalEndpointClient.onInit` 的 `$mount` 登记。缺了说明有人把客户端形态
    // 换成了不挂载的替身：在这里就报，别等到打开终端 tab 才在调用处炸成 `Cannot read properties of undefined`。
    const face = this.faceOf();
    // 传**本行 ctx**（不是 `ctx.root`）：子能读父，而服务生命周期随本行卸载（挂根上就漏了）。
    // 跨行的读取（`SidebarTerminalSlots` 装上游终端标签）由它显式取实例传给 deps，不按名字读 store。
    // 清理在上游构造里（同一个 ctx 的 `effect`），这里不重复挂。
    this.webTerminals = new ClientTerminals(ctx, face);
  }
}
