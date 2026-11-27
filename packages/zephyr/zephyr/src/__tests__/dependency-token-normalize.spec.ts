// 依赖边的令牌必须**归一**：`inject(实现类)` 与「实现类继承来的契约令牌」不是同一个对象。
//
// 真机症状（task-25）：
// ```
// Error: sidebarRightTabs 未初始化：装配顺序错误（onInit 之前被调用）
//   at get face (tabs.service.ts:37)
//   at SidebarRightDefault.onInit (controller.service.ts:170)
// ```
// `SidebarRightDefault` 用 `inject(SidebarRightTabsHandle)` 读**实现类**，而 `byToken` 记的是
// `tokenMetaOf(实现类).token` = 契约 ctor。两者不是同一个对象 → 依赖边找不到 → 消费者排到提供者之前。
//
// 实测（同一条 spec 里也断言这三条，它们是依赖边成立的前提）：
// ```
// 契约 ctor === meta.token        true
// 实现 ctor === meta.token        false   ← 归一要做的事就在这里
// 占位 token  === 实现 ctor       true    ← injectPlaceholderOf 存的是 inject() 收到的那个类
// ```
import { describe, expect, test } from "@morlay/zephyr/testing";
import {
  bootstrapApplication,
  inject,
  Injectable,
  InjectionToken,
  tokenMetaOf,
  type App,
} from "@morlay/zephyr";

/** 契约：消费者真正依赖的那份面。 */
@Injectable()
abstract class LazyFace {
  abstract value(): string;
}

/**
 * 实现类：`extends 契约`，所以 `tokenMetaOf(Impl).token` 是**契约 ctor** 而不是 `Impl`。
 *
 * 这一层继承正是真机事故的土壤：`inject(Impl)` 与「行表里记的契约令牌」不是同一个对象。
 */
@Injectable()
class LazyImpl extends LazyFace {
  /** `onInit` 之前是 `false`：消费者若排在前面，读它就是运行期那句「未初始化」。 */
  private ready = false;

  onInit(): void {
    this.ready = true;
  }

  value(): string {
    if (!this.ready) throw new Error("LazyImpl 未初始化：装配顺序错误（onInit 之前被调用）");
    return "ready";
  }
}

/** 消费者：用 **实现类** 注入（不是契约），并在自己的 `onInit` 里读它。 */
@Injectable()
class LazyConsumer {
  readonly dep = inject(LazyImpl);

  captured = "onInit-not-run";

  onInit(): void {
    // 排在提供者之前时这里会抛（正是真机那句「未初始化」）；排对了才拿得到值。
    this.captured = this.dep.value();
  }
}

describe("依赖边的令牌归一", () => {
  test("inject(实现类) 的消费者排到它的契约提供者之后（清单故意倒序）", async () => {
    // 清单顺序：消费者在前、提供者在后。排序必须把提供者提上来。
    const app: App = await bootstrapApplication({
      providers: [LazyConsumer, LazyImpl],
      timeoutMs: 20_000,
    });
    try {
      expect(app.get(LazyConsumer).captured, "消费者必须读到已 onInit 的实现").toBe("ready");
    } finally {
      await app.dispose();
    }
  });

  test("三组身份：契约=meta.token，实现≠自己，实现≠契约", () => {
    // 这三条是上面那条依赖边成立的**前提**。它们若变（比如以后实现类也登记自己的令牌），
    // 归一那行要重新判——不该靠人记。
    expect(tokenMetaOf(LazyFace as never).token).toBe(LazyFace);
    expect(tokenMetaOf(LazyImpl as never).token).toBe(LazyFace);
    expect((LazyImpl as object) === (LazyFace as object)).toBe(false);
  });

  test("值令牌（InjectionToken）归一后是自身——归一不误伤它", () => {
    const VALUE = InjectionToken<{ x: number }>("zephyr-spec-value-token");
    expect(tokenMetaOf(VALUE as never).token).toBe(VALUE);
    expect(tokenMetaOf(VALUE as never).value).toBe(true);
  });

  test("多值令牌不进依赖边（排序另有语义），单值消费者照旧可排", async () => {
    @Injectable({ multi: true })
    abstract class Step {
      abstract order(): number;
    }
    @Injectable()
    class StepA extends Step {
      order(): number {
        return 1;
      }
    }
    @Injectable()
    class Runner {
      readonly steps = inject.all(Step);
    }
    const app: App = await bootstrapApplication({ providers: [Runner, StepA], timeoutMs: 20_000 });
    try {
      expect(app.getAll(Step).length).toBe(1);
      expect(app.get(Runner).steps.length).toBe(1);
    } finally {
      await app.dispose();
    }
  });
});
