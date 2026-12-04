// 只用**一份清单** boot 的诊断：抓「这份清单依赖了没写在里面的服务」这一类。
//
// 为什么要它：bundle 的 client 行跑在 dsh 宿主里，宿主提供的东西会掩盖「我们少装了」。缺的行有两种坏法——
// **解析不到**（宿主也缺，B 里会挂，响亮）与**解析到但不是我们的实现**（`hosted()` 静默采纳宿主那份，更危险）。
// 这里抓前一种；后一种的判据在 `__tests__/remote-adoption.spec.ts`。
//
// 为什么逐个「拆掉消费者再重试」：`bootstrapApplication` 的预检在**第一个**缺提供者处就抛，一次只能看见一条，
// 而诊断要的是完整清单。拆的是消费者（不是提供者），所以下一轮暴露的是另一条边，不是被掩盖的同一个错。
import { bootstrapApplication, tokenMetaOf, type ProviderEntry } from "@morlay/zephyr";
import { propertyOf } from "../client/shape.ts";

/** 一条缺口：解析不到的服务名 + 需要它的行（消费者类名）。 */
export interface AloneGap {
  /** 服务名（契约的 `@Injectable({ name })` 或派生名）。 */
  readonly name: string;
  /** 需要它的消费者类名（去重）。 */
  readonly consumers: readonly string[];
}

/** 单独 boot 的诊断结果。 */
export interface AloneReport {
  /** 只用这份清单 boot 时解析不到的服务名（按发现顺序，同名合并消费者）。 */
  readonly gaps: readonly AloneGap[];
  /** 拆到无法再拆之后剩下的那个失败（不是「缺提供者」的错原样留在这里）；没有就是 `undefined`。 */
  readonly stoppedBy: string | undefined;
}

/** 最多拆几轮：清单规模的粗上界，防一个自指的错把循环拖住。 */
const MAX_ROUNDS = 40;

/**
 * 一份清单会提供的服务名（按令牌元数据，含 alias）。
 *
 * 用途是**滤掉级联**：拆掉消费者之后，它原本提供的那一行也会跟着消失，下一轮就会报出一个假的缺口。
 * 「这个名字本来就在清单里」的缺口一律不算——它只是拆的副作用。
 * @param providers - 原始清单（拆之前的那一份）。
 * @returns 服务名集合。
 */
function providedNames(providers: readonly ProviderEntry[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const entry of providers) {
    const impl = implOf(entry);
    if (impl === undefined) continue;
    try {
      names.add(tokenMetaOf(impl).name);
    } catch {
      // 没有令牌元数据的条目（值 / 工厂条目）不产生服务名，跳过即可。
    }
  }
  return names;
}

/**
 * 条目对应的实现类。
 * @param entry - 清单条目。
 * @returns 构造面，或 `undefined`（取不到形状时）。
 */
function implOf(entry: ProviderEntry): Function | undefined {
  if (typeof entry === "function") return entry;
  // 值 / 工厂条目把实现类放在 `provide` 上：反射读一次，判过类型再用（条目形状是别人给的联合类型）。
  const provide = propertyOf(entry, "provide");
  return typeof provide === "function" ? provide : undefined;
}

/**
 * 用一份清单单独 boot（不传宿主 `ctx`），把解析不到的注入逐条列出来。
 *
 * 起好的装配会立刻 `dispose`：这里只报诊断，不留装配。
 * @param providers - 要单独 boot 的清单（bundle / 应用自己的那一份）。
 * @returns 缺口清单与最终停下的原因。
 */
export async function mountBundleAlone(providers: readonly ProviderEntry[]): Promise<AloneReport> {
  let list = [...providers];
  const found = new Map<string, string[]>();
  const report = (): AloneReport => ({
    gaps: [...found].map(([name, consumers]) => ({ name, consumers })),
    stoppedBy: undefined,
  });
  const provided = providedNames(providers);
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    try {
      const app = await bootstrapApplication({ providers: list });
      await app.dispose();
      return report();
    } catch (error) {
      const gap = gapOf(error);
      if (gap === undefined) return { ...report(), stoppedBy: messageOf(error) };
      // 只在「原始清单里没有这一行」时记缺口：清单本来提供它，那这条是拆出来的副作用。
      if (!provided.has(gap.name)) {
        const consumers = found.get(gap.name) ?? [];
        if (!consumers.includes(gap.consumer)) consumers.push(gap.consumer);
        found.set(gap.name, consumers);
      }
      const next = list.filter((entry) => implOf(entry)?.name !== gap.consumer);
      // 消费者不在清单里（或已经拆过）：再拆也拆不掉，把当前这个错当结论。
      if (next.length === list.length) return { ...report(), stoppedBy: messageOf(error) };
      list = next;
    }
  }
  return { ...report(), stoppedBy: `拆了 ${String(MAX_ROUNDS)} 轮还没结束：清单可能自指` };
}

/**
 * 从装配失败的文案里取出「缺哪个服务、谁要它」。
 *
 * 两种来源同一形状：预检 `assertResolvable`（`没有提供者：X（Y 需要它）`）与注入填充 `fillRow`
 * （`没有提供者：X（行名 Z；Y 需要它）`）。
 * @param error - 装配抛出的错。
 * @returns 缺口，或 `undefined`（不是「缺提供者」这一类）。
 */
function gapOf(error: unknown): { name: string; consumer: string } | undefined {
  const matched = /没有提供者：(\S+?)（[^）]*?([A-Za-z0-9_$]+) 需要它）/.exec(messageOf(error));
  const name = matched?.[1];
  const consumer = matched?.[2];
  return name === undefined || consumer === undefined ? undefined : { name, consumer };
}

/**
 * 错误文案（`Error` 取 message，其余 `String`）。
 * @param error - 抛出物。
 * @returns 文案。
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}