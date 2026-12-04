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
      // 两个分支都明确回值：`then` 的回调口径统一（`always-return`），这里没有要交出去的值。
      if (this.disposed) return undefined;
      this.open();
      return undefined;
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
    const control: unknown = namespace === undefined ? undefined : namespace.control;
    if (namespace === undefined || !isCallable(control)) {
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
    const stream = openControlStream(control, namespace, controller.signal);
    void (async (): Promise<void> => {
      try {
        for await (const frame of stream) {
          if (!isControlFrame(frame)) {
            // 形状对不上也**不丢**：上游加新帧时这里先说话，别静默停在旧值。
            console.warn("[projections] 形状不认识的 control 帧：%o", frame);
            continue;
          }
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
/**
 * 面上取到的方法：`typeof value === "function"` 的收窄（`Function` 交不出调用签名，得自己判）。
 * @param value - 面上取到的成员。
 * @returns 是不是可调用的方法。
 */
function isCallable(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === "function";
}

/**
 * 逐帧面：只判 `Symbol.asyncIterator` 在不在（上游控制流就是一条 async iterator）。
 * @param value - `control(signal)` 的返回值。
 * @returns 是不是逐帧面。
 */
function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === "object" && value !== null && Symbol.asyncIterator in value;
}

/**
 * 开一条 `remote.<ns>.control(signal)` 流。
 *
 * namespace 面是**动态回落**的（`remoteNamespaceOf` 只保证「成员名 → 值」），所以方法在调用点只是一个
 * 无签名的可调用值：参数形态照上游 `SessionControlFrame` 那一侧给，返回值收窄成逐帧面。两处都判，判不过
 * 说明服务端版本不配对——当场抛，别让一条空流把「所有宿主算出来的值」停在旧值上。
 * @param control - 面上取到的 `control` 方法。
 * @param owner - 方法要的 `this`（那份 namespace 面）。
 * @param signal - 中止信号。
 * @returns 逐帧面（帧形状由 `isControlFrame` 再判）。
 */
function openControlStream(
  control: (...args: unknown[]) => unknown,
  owner: object,
  signal: AbortSignal,
): AsyncIterable<unknown> {
  const opened: unknown = control.call(owner, signal);
  if (!isAsyncIterable(opened)) {
    throw new Error("remote.session.control 没有返回逐帧面：服务端版本不配对？");
  }
  return opened;
}

/**
 * 运行期判一帧 `ControlFrame`。
 *
 * `ControlFrame` 的字段**全是可选的**，所以「是不是它」= 出现的字段都得对：类型标签是字符串、
 * `sessionId` 是字符串、`seq` 是数字、`changes` 是「key 为字符串、val 随意」的数组、`value` 是基线块。
 * 多出来的字段不拦（上游加字段时宽容度与上游一致），缺字段也不拦。
 * @param value - 流里的一帧。
 * @returns 是不是本域认识的控制帧。
 */
function isControlFrame(value: unknown): value is ControlFrame {
  if (typeof value !== "object" || value === null) return false;
  const type: unknown = Reflect.get(value, "type");
  if (type !== undefined && typeof type !== "string") return false;
  const sessionId: unknown = Reflect.get(value, "sessionId");
  if (sessionId !== undefined && typeof sessionId !== "string") return false;
  const seq: unknown = Reflect.get(value, "seq");
  if (seq !== undefined && typeof seq !== "number") return false;
  const changes: unknown = Reflect.get(value, "changes");
  if (changes !== undefined && !isChanges(changes)) return false;
  const block: unknown = Reflect.get(value, "value");
  if (block !== undefined && !isBaselineBlock(block)) return false;
  return true;
}

/**
 * 增量段：一个数组，每项带字符串 `key`（`val` 随意）。
 * @param value - 帧上的 `changes`。
 * @returns 是不是增量段。
 */
function isChanges(
  value: unknown,
): value is readonly { readonly key: string; readonly val?: unknown }[] {
  if (!Array.isArray(value)) return false;
  return value.every((change: unknown) => {
    if (typeof change !== "object" || change === null) return false;
    return typeof Reflect.get(change, "key") === "string";
  });
}

/**
 * 基线块：`projections` 是「会话 id → 该会话的投影块」的表（块里 `asOfSeq` 是数字、`values` 是表）。
 * @param value - 帧上的 `value`。
 * @returns 是不是基线块。
 */
function isBaselineBlock(value: unknown): value is NonNullable<ControlFrame["value"]> {
  if (typeof value !== "object" || value === null) return false;
  const projections: unknown = Reflect.get(value, "projections");
  if (projections === undefined) return true;
  if (typeof projections !== "object" || projections === null || Array.isArray(projections)) {
    return false;
  }
  return Object.values(projections).every((block: unknown) => {
    if (typeof block !== "object" || block === null) return false;
    const asOfSeq: unknown = Reflect.get(block, "asOfSeq");
    if (asOfSeq !== undefined && typeof asOfSeq !== "number") return false;
    const values: unknown = Reflect.get(block, "values");
    return values === undefined || (typeof values === "object" && values !== null);
  });
}

