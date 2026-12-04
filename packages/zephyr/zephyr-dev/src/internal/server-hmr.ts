// 开发态的**服务端 HMR**：源码变了就换整棵行树，但**只在服务端空闲时**。
//
// 为什么整树重载而不是模块级热替换：行之间通过令牌/名字互相引用（`inject(SessionStore)` 拿到的是
// **实例**），换掉一个模块而保留别的行，等于让旧行继续握着旧实例——那比直接报错更难查。
// 整树重载的语义清晰：`dispose()` 收干旧树，`bootstrapApplication` 起新树。
//
// 为什么必须等空闲：有在途调用时换树，那条请求会拿到半新半旧的对象图（前半段用旧实例、后半段用新实例）。
// "空闲"的判据分两层：
//   - **传输层**：装了这一行的装配里 `MuxServer.inFlight()` 为 0（没有 unary 在跑、没有开着的流），
//     没装时这条判据缺席；
//   - **各域**：登记到 `IdleGuard` 的每一条都说空闲（agent 没有开着的 turn、后台任务都收了尾）。
//     装配面不交这份知识——某个令牌算不算「忙」只有那个域自己知道。
//
// 变更**来源**不在这里：谁服务前端资产（dev 的 vite）谁知道哪些文件该触发换树，
// 所以订阅的是 `ClientAssets.onServerSourceChange`，本行只负责"等空闲、换树"。
import {
  inject,
  Injectable,
  Logger,
  type Context,
  type OnInit,
  type OnDispose,
} from "@morlay/zephyr";
import {
  ClientAssets,
  DevHmr,
  IdleGuard,
  type MuxServer,
  type DevHmrHooks,
} from "@morlay/zephyr-app";

/**
 * 值能不能当传输层（`MuxServer`）用：按名字读到的永远是 `unknown`，这里只查 `inFlight` 在不在。
 * @param value - `ctx.get("zephyr-mux-server", false)` 的结果。
 * @returns 载体，或 `undefined`。
 */
function muxServerOf(value: unknown): MuxServer | undefined {
  return isMuxServer(value) ? value : undefined;
}

/**
 * 判据：是不是传输层（`inFlight()` 是这份装配唯一用到的读口）。
 * @param value - 候选值。
 * @returns 能不能当 `MuxServer` 用。
 */
function isMuxServer(value: unknown): value is MuxServer {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "inFlight") === "function"
  );
}
/** 调度参数（装配面经 `configure` 或构造参数给）。 */
export interface ServerHmrOptions {
  /** 轮询间隔（毫秒）：文件变化后按这个节奏查空闲。 */
  readonly pollMs?: number;
  /** 等空闲的上限（毫秒）：超时也重载（宁可打断，也别让开发者的改动永远不生效）。 */
  readonly maxWaitMs?: number;
}

/**
 * 收到文件变化后，等空闲再重载一次。
 *
 * 多次变化合并成一次重载：等空闲期间又变了，只延长等待，不排队。
 */
@Injectable()
export class ServerHmr extends DevHmr implements OnInit, OnDispose {
  /**
   * 行 ctx（`onInit` 记下）：传输层的忙碌判据要**调用时**读 `muxServer`。
   *
   * 为什么不 `inject.optional(MuxServer)`：本行由 `devProviders()` 挂，`zephyr dev` 把它**叠在
   * 应用清单之前**，而 wire 载体在应用清单里（`apps/zephyr-custom/src/zephyr.provide.ts` 的
   * `provideMuxServer()`）——两段 apply。装配期求值只会读到 `undefined` 且不再更新，症状是
   * 「传输层忙碌判据静默缺席」：mux 有在途调用时照样换树。
   * 判据见 `.agents/standards/how-to-write.md` 的 `inject.optional` 一节：跨包消费 + 提供方各自 apply
   * → 不用判，直接调用时读。
   */
  private rowCtx: Context | undefined;

  private readonly logger = inject(Logger);

  /**
   * 变更来源：谁服务前端资产，谁报"服务端源码变了"。
   *
   * `optional`：本行也能装在没有前端资产的形态里（那是直接 `notify` 的调度测试），
   * 契约的**必需**前置只对 `ServeDefault` 成立——没有资产就没有页面，但没有资产照样可以换树。
   */
  private readonly clientAssets = inject.optional(ClientAssets);

  /**
   * 各域的忙碌判据：一条都没有就是空闲（生产形态没人装实现，那条路上也不会换树）。
   *
   * 不判空数组以外的东西：`inject.all` 在没装实现时给空数组；没走容器直接 `new` 的实例上它是
   * 占位对象，所以下面判 `Array.isArray`——与 `clientAssets` 那条同一个理由。
   */
  private readonly guards = inject.all(IdleGuard);

  /** 这一轮累积的待重载文件（同一批变化合并）。 */
  private readonly pending = new Set<string>();

  private hooks: DevHmrHooks | undefined;

  private unsubscribe: (() => void) | undefined;

  private running: Promise<void> | undefined;

  private timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * @param options - 调度参数（见 {@link ServerHmrOptions}）。
   */
  constructor(private readonly options: ServerHmrOptions = {}) {
    super();
  }

  /**
   * 记下本行的 ctx：传输层的忙碌判据在**调用时**才读（见 {@link rowCtx}）。
   * @param ctx - 本行的行 ctx。
   */
  onInit(ctx: Context): void {
    this.rowCtx = ctx;
  }

  /**
   * 装上空闲判据与重载动作，并订阅变更来源。
   * @param hooks - 见 {@link DevHmrHooks}。
   * @returns 撤销函数：停订阅、忘掉钩子（已在跑的那一轮照常收尾）。
   */
  install(hooks: DevHmrHooks): () => void {
    this.unsubscribe?.();
    this.hooks = hooks;
    // 判 `function` 而不只判 `undefined`：没走装配直接 `new` 的实例上，注入字段还是占位对象
    // （它 truthy 但没有任何方法），只判空会在 `install` 当场抛。
    const source = this.clientAssets;
    this.unsubscribe =
      source === undefined || typeof source.onServerSourceChange !== "function"
        ? undefined
        : source.onServerSourceChange((file) => {
            this.notify(file);
          });
    return () => {
      this.unsubscribe?.();
      this.unsubscribe = undefined;
      this.hooks = undefined;
    };
  }

  /**
   * 报告"源码变了"。重复调用会**合并**成一次重载（同一批变化的文件一起交给 `restart`）。
   * @param files - 变化的源文件绝对路径。
   */
  notify(...files: readonly string[]): void {
    for (const file of files) this.pending.add(file);
    if (files.length > 0) {
      this.logger.info("[server-hmr] 源码变化（%s），等空闲后重载", files.join(", "));
    }
    this.schedule();
  }

  /** 停掉轮询与订阅（卸载时调用）。 */
  onDispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.hooks = undefined;
  }

  /** 开始/继续等空闲。 */
  private schedule(): void {
    if (this.timer !== undefined) return;
    const hooks = this.hooks;
    if (hooks === undefined) return;
    const pollMs = this.options.pollMs ?? 200;
    const deadline = Date.now() + (this.options.maxWaitMs ?? 60_000);
    const tick = (): void => {
      this.timer = undefined;
      if (this.pending.size === 0 || this.hooks === undefined) return;
      const busy = this.isBusy();
      if (busy && Date.now() < deadline) {
        this.timer = setTimeout(tick, pollMs);
        return;
      }
      if (busy) this.logger.warn("[server-hmr] 等空闲超时，仍然重载");
      const files = [...this.pending];
      this.pending.clear();
      this.running ??= this.restartOnce(files).finally(() => {
        this.running = undefined;
        // **重载期间又变了**：`notify` 会把它们攒进 `pending`，但那次 `schedule` 因为
        // `timer`/`running` 在忙直接返回——不在这里续一轮，这批变化就永远丢了。
        if (this.pending.size > 0) this.schedule();
      });
    };
    this.timer = setTimeout(tick, pollMs);
  }

  /**
   * 现在能不能换树：传输层与各域都说空闲才行。
   * @returns 忙为 `true`。
   */
  private isBusy(): boolean {
    const mux = this.muxServer();
    if (mux !== undefined && typeof mux.inFlight === "function" && mux.inFlight() > 0) return true;
    const guards = this.guards;
    return Array.isArray(guards) && guards.some((guard) => ! guard.isIdle());
  }

  /**
   * wire 载体（传输层）：**调用时**按名字读，见 {@link rowCtx}。
   *
   * 判 `function` 而不只判 `undefined`：`ctx.get` 拿到的是发布时的值，装配里给替身（`useValue`）时
   * 不保证有这个方法，只判空会在 `isBusy` 当场抛。
   * @returns 载体或 `undefined`（这份装配没有传输层）。
   */
  private muxServer(): MuxServer | undefined {
    return muxServerOf(this.rowCtx?.get("zephyr-mux-server", false));
  }

  /**
   * 执行一次重载；失败只留痕（开发态不该因为一次重载失败就退出）。
   * @param files - 这一轮累积的变化文件。
   */
  private async restartOnce(files: readonly string[]): Promise<void> {
    const hooks = this.hooks;
    if (hooks === undefined) return;
    try {
      await hooks.restart(files);
      this.logger.info("[server-hmr] 重载完成");
    } catch (error) {
      this.logger.error("[server-hmr] 重载失败：%s", String(error));
    }
  }
}
