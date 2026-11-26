// 会话域的**投影中继**：把 `session/control` 这条宿主流接到每个会话的 `ProjectionValueStore` 上。
//
// 为什么在会话域而不是框架：`session` 这个命名空间与 `SessionControlFrame` 的形状都是**本域的 wire 事实**
// （宿主 `SessionControlController` 算投影、推 `baseline` + `projection` 帧）。框架只留通用的
// `ProjectionValueStore`（键 → 值 + seq 语义），不解释任何一个命名空间。
//
// 分工：
//   - 宿主：算投影、推帧；
//   - 本域（这里）：维护"会话 → 投影 store"，消费那条流，按 `seq` 语义写入；
//   - 消费方：只读 `faceOf(sessionId, key)`，不碰流、不碰 seq。
//
// 少了这一层，每个消费方都要自己 for-await 一条流、自己写 seq 比较——就会各自写出"偶尔回退"的时序 bug。
import { inject, Injectable, type OnDispose, type OnInit } from "@morlay/zephyr";
import { ClientConnection, Remote } from "@morlay/zephyr-app/contract";
import { ProjectionValueStore, type ProjectionFace } from "@morlay/zephyr-app/client";
import { remoteNamespaceOf } from "@morlay/zephyr-app/client/remote";

/** 本层读的那一组 namespace（`session/control` 那条流）：等挂载与读方法都按它来，不各写一次字面量。 */
const SESSION_NAMESPACE = "session";

/**
 * 一帧控制流（上游 `SessionControlFrame`）：`baseline`（每条流一代一条）+ `projection`（每个提交事件一条）。
 *
 * `projection` 帧带的是 `changes: [{ key, val }]`——**没有** `key` / `value` 两个顶层字段；
 * 那种旧形状（`{ type: 'projection', key, value }`）宿主早就不发了。
 */
interface ControlFrame {
  readonly type?: string;
  readonly value?: {
    readonly projections?: Record<
      string,
      { readonly asOfSeq?: number; readonly values?: Record<string, unknown> }
    >;
  };
  readonly sessionId?: string;
  readonly seq?: number;
  readonly changes?: readonly { readonly key: string; readonly val?: unknown }[];
}

/** 框架对外给出的投影读面。 */
@Injectable()
export abstract class Projections {
  /**
   * 某个会话的一个投影键的读面（identity-stable，可先订阅后才有值）。
   * @param sessionId - 会话身份。
   * @param key - 投影键（`permissions` / `modelSelection` / `title`…）。
   * @returns 读面。
   */
  abstract faceOf(sessionId: string, key: string): ProjectionFace;

  /**
   * 某个会话的整份投影 store（要 `values()` / `subscribeAny()` 的消费方用）。
   * @param sessionId - 会话身份。
   * @returns store（不存在就建一个空的）。
   */
  abstract storeOf(sessionId: string): ProjectionValueStore;

  /**
   * 用一帧基线校准某个会话（`session/follow` 首帧的 `projections` 走这里）。
   * @param sessionId - 会话身份。
   * @param baseline - 基线块。
   */
  abstract seed(
    sessionId: string,
    baseline: { readonly asOfSeq: number; readonly values: Readonly<Record<string, unknown>> },
  ): void;

  /**
   * 用列表行上的 cached 值填空（只在没有 sequenced 行时生效）。
   * @param sessionId - 会话身份。
   * @param values - 键 → 值。
   */
  abstract applyCached(sessionId: string, values: Readonly<Record<string, unknown>>): void;
}

/** 默认实现：订阅 `remote.session.control`，把帧分发给对应会话的 store。 */
@Injectable()
export class ProjectionsDefault extends Projections implements OnInit, OnDispose {
  private readonly remote = inject(Remote);

  /**
   * 连接面：**可选**。有它才跟连接代换代（换连接 = 旧值作废）；
   * 只装数据面的场景（会话目录的单元测试、纯 node）没有它，按单代跑。
   */
  private readonly connection = inject.optional(ClientConnection);

  private readonly stores = new Map<string, ProjectionValueStore>();

  /** 当前连接代：换代时清空所有值（旧代的帧不能留到新一代）。 */
  private generation: number | undefined;

  private stopStream: (() => void) | undefined;

  onInit(): void {
    const connection = this.connection;
    if (connection !== undefined) {
      this.generation = connection.generation.getSnapshot()?.id;
      this.stopGeneration = connection.generation.subscribe(() => {
        const next = connection.generation.getSnapshot()?.id;
        if (next === this.generation) return;
        this.generation = next;
        // 换代：值全部作废（面保留），再重开流拿新基线。
        for (const store of this.stores.values()) store.clear();
        this.open();
      });
    }
    // 等**这一组**挂上再开流：`whenMounted()` 只等第一个 contribution，先到的是别的组时
    // `remote.session` 还不存在，`open()` 会打一条告警，而这条流之后没有别的时机再被重开
    // （症状：界面上所有"宿主算出来的值"停在旧值）。
    void this.remote.whenNamespace(SESSION_NAMESPACE).then(() => {
      if (this.disposed) return;
      this.open();
    });
  }

  faceOf(sessionId: string, key: string): ProjectionFace {
    return this.storeOf(sessionId).faceOf(key);
  }

  /**
   * 卸载：先中止流再退出。
   *
   * 中止放在前面，`catch` 里才能用 `signal.aborted` 把"正常收尾"与"真断连"分开——
   * 否则每次关页面都会打一条 `session/control 结束于错误`。
   */
  onDispose(): void {
    this.disposed = true;
    this.stopStream?.();
    this.stopStream = undefined;
    this.stopGeneration?.();
  }

  /** 卸载标记：`whenMounted()` 迟到的兑现不能再开流。 */
  private disposed = false;

  /** 连接代的订阅退订函数。 */
  private stopGeneration: (() => void) | undefined;

  storeOf(sessionId: string): ProjectionValueStore {
    const existing = this.stores.get(sessionId);
    if (existing !== undefined) return existing;
    const store = new ProjectionValueStore();
    this.stores.set(sessionId, store);
    return store;
  }

  seed(
    sessionId: string,
    baseline: { readonly asOfSeq: number; readonly values: Readonly<Record<string, unknown>> },
  ): void {
    this.storeOf(sessionId).seed(baseline);
  }

  applyCached(sessionId: string, values: Readonly<Record<string, unknown>>): void {
    this.storeOf(sessionId).applyCached(values);
  }

  /** 开一条 `session/control` 流（幂等：先停旧的）。 */
  private open(): void {
    this.stopStream?.();
    const namespace = remoteNamespaceOf(this.remote, SESSION_NAMESPACE);
    const control = namespace?.control;
    if (typeof control !== "function") {
      // 走到这里说明**组挂上了、端点却不在**（服务端版本不配对），是真装配问题：
      // 没有这条流，界面上所有"宿主算出来的值"都不会更新，不静默。
      // 一行摘要，不带栈——这不是可恢复的异常，栈只会在每次装配时重复一遍。
      console.warn(
        `[projections] remote.${SESSION_NAMESPACE}.control 不存在：投影不会随宿主更新（界面会停在旧值）`,
      );
      return;
    }
    const controller = new AbortController();
    this.stopStream = () => {
      controller.abort();
    };
    const stream = (control as (signal: AbortSignal) => AsyncIterable<ControlFrame>).call(
      namespace,
      controller.signal,
    );
    void (async (): Promise<void> => {
      try {
        for await (const frame of stream) {
          this.accept(frame);
        }
      } catch (error) {
        if (!controller.signal.aborted)
          console.error("[projections] session/control 结束于错误：", error);
      }
    })();
  }

  /**
   * 一帧控制流 → store（按**字段**分流：有 `changes` 是增量，有 `value` 是基线）。
   * @param frame - 上游 `SessionControlFrame`。
   */
  private accept(frame: ControlFrame): void {
    // **按字段判，不按 `type` 判**：宽容度必须与上游一致。
    //
    // 上游 `SessionManager.handleControlFrame` 写的是「基线条件 → 换基线，否则读 `sessionId`/`seq`/`changes`」，
    // 它不看 `type`。我们这里按 `type` 判过一次，两边宽容度就不同了：上游换个标签、加个别名、或发个同形状的
    // 新帧，我们就**静默丢帧**——而宽松那边（座位）照常更新，于是「一个界面动、一个界面不动」，只在真机暴露。
    if (frame.changes !== undefined) {
      if (frame.sessionId === undefined) {
        console.warn("[projections] 带 `changes` 却没有 `sessionId` 的 control 帧：%o", frame);
        return;
      }
      const store = this.storeOf(frame.sessionId);
      for (const change of frame.changes) store.apply(change.key, change.val, frame.seq ?? 0);
      return;
    }
    if (frame.value !== undefined) {
      for (const [sessionId, block] of Object.entries(frame.value.projections ?? {})) {
        this.storeOf(sessionId).seed({ asOfSeq: block.asOfSeq ?? 0, values: block.values ?? {} });
      }
      return;
    }
    // 既不是增量也不是基线：**不认识的帧只报警、不丢**（上游加新形状时这里先说话，别静默停在旧值）。
    console.warn("[projections] 不认识的 control 帧：%o", frame);
  }
}
