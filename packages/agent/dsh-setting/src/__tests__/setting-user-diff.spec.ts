// 用户层只存 **diff（相对装配层 base）** 的判据。
//
// 用户报的症：`llm-pi-ai` 保存过一次之后再改装配层（`configure(LlmPiAi, { providers })`）的定义，
// 设置页/运行期看到的还是旧值 —— 因为用户层里那份副本把装配层压住了。
//
// 两条路径都咬：
// - **落盘**（`snapshot()` 就是落盘的那份文档，`SettingLoader.save` 原样写它）；
// - **运行期**（`settingRow` 把持久化值合进行 config 再 `mount`，浅合并会让装配层的其余 provider 消失）。
//
// 「整段写回」不是编出来的形态：`settings/replace` 的契约语义就是「`section` 是该命名空间的新值」
// （`packages/agent/dsh-setting/src/endpoint/settings.endpoint.ts`），上游前端把 `value` 整段抄回来提交也走它。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import {
  bootstrapApplication,
  configure,
  inject,
  Injectable,
  provide,
  type App,
  type ProviderEntry,
} from "@morlay/zephyr";
import {
  AppEnv,
  RemoteHandlers,
  RemoteHandlersDefault,
  Setting,
  SettingSchema,
  provideRemoteGroups,
} from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { SettingDeclaration, settingRow } from "../setting.decorator.ts";
import { diffTree, mergeTree } from "../setting.service.ts";
import { provideSetting } from "../server/setting.provide.ts";
import { settingsNamespaceOf as ns } from "../setting-view.ts";

/** 被测命名空间（假的注册行注册它，真实的 `llm-pi-ai` 由 `dsh-agent` 的用例守）。 */
const NS = "fake-layered";

/**
 * 活 schema：`providers` 是 dict（逐键合并的那一层）、里面带一个数组字段（`models`），
 * 另有一个标量 `other`（用来区分「ns 里还有别的键」与「ns 整体归零」）。
 */
const SCHEMA = {
  type: "object",
  dict: {
    providers: {
      type: "dict",
      inner: {
        type: "object",
        dict: { baseURL: { type: "string" }, models: { type: "array" } },
      },
    },
    other: { type: "string" },
    retryPolicy: { type: "string", meta: { default: "normal" } },
  },
  toJSON: () => ({
    uid: 1,
    refs: {
      "1": { type: "object", dict: { providers: "2", other: "3", retryPolicy: "4" } },
      "2": { type: "dict" },
      "3": { type: "string" },
      "4": { type: "string", meta: { default: "normal" } },
    },
  }),
};

/** 装配层（行 config）：两个 provider + 一个标量。`beta` 就是「内置预设」的位置。 */
const BASE = {
  providers: {
    alpha: { baseURL: "https://alpha.example" },
    beta: { baseURL: "https://beta.v1" },
  },
  other: "base",
};

/** 另一个命名空间：**有 schema 默认、没有装配层**（验「减数是默认层」那一档）。 */
const DEFAULTS_NS = "fake-defaults";

/** 带 `meta.default` 的 schema：`defaultsOf` 从序列化结果里读它。 */
const DEFAULTS_SCHEMA = {
  type: "object",
  dict: { preference: { type: "string", meta: { default: "system" } } },
  toJSON: () => ({
    uid: 1,
    refs: {
      "1": { type: "object", dict: { preference: "2" } },
      "2": { type: "string", meta: { default: "system" } },
    },
  }),
};

/** 注册「有默认、无装配层」那一档的假行。 */
@Injectable()
class FakeDefaults {
  private readonly schemas = inject(SettingSchema);

  onInit(): void {
    this.schemas.register(DEFAULTS_NS, DEFAULTS_SCHEMA);
  }
}

/** 本次 bootstrap 要注册的装配层（行 config）。用模块级变量给：构造参数会被 DI 规范化路径改写，不宜当数据通道。 */
let registeredBase: Record<string, unknown> | undefined;

/** 一条带**装配层**（行 config）的注册行。 */
@Injectable()
class FakeLayered {
  private readonly schemas = inject(SettingSchema);

  onInit(): void {
    this.schemas.register(NS, SCHEMA, registeredBase);
  }
}

/** `settingRow` 每次 `mount` 收到的 config（判据 7 用它看运行期）。 */
const mounted: unknown[] = [];

/**
 * 假的适配行基类：`settingRow` 的模板只要求「有 `mount`、可选 `rowConfig`」。
 *
 * 收下的 `config` 就是 `settingRow` 合出来的那一份——真上游（`fromCordis` 包的行）收到的也是它。
 */
class FakeUpstream {
  constructor(readonly rowConfig?: unknown) {}

  async mount(_ctx: unknown, config?: unknown): Promise<void> {
    mounted.push(config);
  }
}

/**
 * 走 `settingRow` 模板的假设置项：与 `LlmPiAi` 同形（`@Setting` 声明 ns + 读持久化 → mount）。
 */
@Injectable()
@SettingDeclaration({ ns: NS, config: SCHEMA })
class FakeMountedRow extends settingRow(FakeUpstream) {
  protected settingDeps(): Record<string, unknown> {
    return {};
  }
}

/** 没有覆写 `settingDeps()` 的设置项：装配期就该当场报，报错里点出缺的那个成员。 */
@Injectable()
class BareMountedRow extends settingRow(FakeUpstream) {}

/**
 * 本用例专属的数据根（用完删）。
 * @returns 临时目录。
 */
async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dsh-setting-diff-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

/**
 * 起一棵只装设置模块的应用。
 * @param root - 数据根（同一 root 再起一次就是「重启」）。
 * @param rows - 本用例的注册行。
 * @returns 起好的应用。
 */
async function boot(root: string, rows: readonly ProviderEntry[]): Promise<App> {
  const app = await bootstrapApplication({
    providers: [
      { provide: AppEnv, useValue: createTestingAppEnv({ root }) },
      ...provideSetting(),
      ...rows,
      RemoteHandlersDefault,
      ...provideRemoteGroups(),
    ],
    timeoutMs: 20_000,
  });
  onTestFinished(() => app.dispose().catch(() => {}));
  return app;
}

/** `settings/describe` 里一个命名空间视图：本 spec 读到的三位。 */
interface NamespaceView {
  readonly ns: string;
  readonly value: {
    readonly providers?: Readonly<Record<string, { readonly baseURL?: string }>>;
  } & Record<string, unknown>;
  readonly user?: unknown;
}

/**
 * 一个条目够不够当命名空间视图（`ns` 字符串 + `value` 是对象）。
 * @param value - `namespaces` 里的元素。
 * @returns 够用为 `true`。
 */
function isNamespaceView(value: unknown): value is NamespaceView {
  if (typeof value !== "object" || value === null) return false;
  if (typeof Reflect.get(value, "ns") !== "string") return false;
  const view: unknown = Reflect.get(value, "value");
  return typeof view === "object" && view !== null;
}

/**
 * `settings/describe` 的读数里某个命名空间的视图。
 * @param described - `handlers.invoke("settings/describe", {})` 的返回值。
 * @param namespace - 命名空间名。
 * @returns 该视图，或 `undefined`。
 */
function namespaceViewOf(described: unknown, namespace: string): NamespaceView | undefined {
  if (typeof described !== "object" || described === null) return undefined;
  const namespaces: unknown = Reflect.get(described, "namespaces");
  if (!Array.isArray(namespaces)) return undefined;
  return namespaces.filter(isNamespaceView).find((entry) => entry.ns === namespace);
}

describe("用户层只存 diff（相对装配层 base）", () => {
  test("整段写回（含装配层字段）⇒ 落盘只留用户真正改过的叶子，其余 provider 不进文档", async () => {
    const root = await makeRoot();
    registeredBase = BASE;
    const app = await boot(root, [FakeLayered]);
    const setting = app.get(Setting);

    // 上游前端的形态：把读到的整段抄回来、只改其中一个字段，再一次 `replace` 提交。
    await setting.replace(ns(NS), {
      providers: {
        alpha: { baseURL: "https://alpha.changed" },
        beta: { baseURL: "https://beta.v1" },
      },
    });

    // 只有真正变了的那一个叶子进文档；`beta` 与 base 逐字相同，不该有副本。
    expect(setting.snapshot()[NS]).toEqual({
      providers: { alpha: { baseURL: "https://alpha.changed" } },
    });
  });

  test("装配层之后改内置 provider 的定义 ⇒ 用户层没有该字段，重读取到新定义", async () => {
    const root = await makeRoot();
    registeredBase = BASE;
    const first = await boot(root, [FakeLayered]);
    await first.get(Setting).replace(ns(NS), {
      providers: {
        alpha: { baseURL: "https://alpha.changed" },
        beta: { baseURL: "https://beta.v1" },
      },
    });
    await first.dispose();

    // 装配层把内置 provider 的定义换了（`beta.v1` → `beta.v2`），重启读回。
    registeredBase = {
      providers: {
        alpha: { baseURL: "https://alpha.example" },
        beta: { baseURL: "https://beta.v2" },
      },
      other: "base",
    };
    const second = await boot(root, [FakeLayered]);
    const described: unknown = await second
      .get(RemoteHandlers)
      .invoke("settings/describe", {});
    const view = namespaceViewOf(described, NS);
    if (view === undefined) throw new Error("settings/describe 里没有被测命名空间的视图");

    // 正面判据：用户没碰 `beta`，就该拿到装配层的**新**定义。
    expect(view.value.providers?.["beta"]).toEqual({ baseURL: "https://beta.v2" });
    // 用户改过的 `alpha` 仍然生效。
    expect(view.value.providers?.["alpha"]).toEqual({ baseURL: "https://alpha.changed" });
  });

  test("用户把字段改回与 base 相同的值 ⇒ 该键从落盘消失（diff 归零，不留等值副本）", async () => {
    const root = await makeRoot();
    registeredBase = BASE;
    const app = await boot(root, [FakeLayered]);
    const setting = app.get(Setting);

    await setting.replace(ns(NS), {
      providers: { alpha: { baseURL: "https://alpha.changed" } },
      other: "user",
    });
    // 改回 base 的原值：`alpha` 整条从用户层消失，`other` 仍是用户改过的值。
    await setting.replace(ns(NS), {
      providers: { alpha: { baseURL: "https://alpha.example" } },
      other: "user",
    });

    expect(setting.snapshot()[NS]).toEqual({ other: "user" });
  });

  test("用户层整体归零 ⇒ 该 ns 从文档里消失（不是留一个空对象）", async () => {
    const root = await makeRoot();
    registeredBase = BASE;
    const app = await boot(root, [FakeLayered]);
    const setting = app.get(Setting);

    // 每个键都与 base 逐字相同 ⇒ 用户层没有任何差异。
    await setting.replace(ns(NS), {
      providers: { alpha: { baseURL: "https://alpha.example" } },
      other: "base",
    });

    // 留 `{}` 会让视图的 `user` 变成 `{}` 而不是缺省（`removable` / `draft.user` 按它判断）。
    expect(Object.hasOwn(setting.snapshot(), NS)).toBe(false);
  });

  test("数组字段没有 diff：整表进用户层（`mergeTree` 的数组语义是整体替换）", async () => {
    const root = await makeRoot();
    registeredBase = {
      providers: {
        alpha: {
          baseURL: "https://alpha.example",
          models: [
            { id: "a", name: "A" },
            { id: "b", name: "B" },
          ],
        },
      },
    };
    const app = await boot(root, [FakeLayered]);
    const setting = app.get(Setting);

    // 用户删掉 `b`：数组没有元素级操作，只能整表写。
    await setting.replace(ns(NS), { providers: { alpha: { models: [{ id: "a", name: "A" }] } } });

    // 这条是**钉口径**的守卫（diff 化前后都该这样）：它挡住「以后有人把整表当成 bug 去改」。
    expect(setting.snapshot()[NS]).toEqual({
      providers: { alpha: { models: [{ id: "a", name: "A" }] } },
    });
  });

  test("没有装配层的 ns：用户层就是全量，空的 route 也不许被剪掉", async () => {
    const root = await makeRoot();
    // 这一条验的正是「没有装配层」：显式清掉上一条用例留下的模块级状态。
    registeredBase = undefined;
    const app = await boot(root, []);
    const setting = app.get(Setting);

    // `providers.gamma = {}` 是上游「显式声明一条空 route」的写法（`materializesNativeProfile`）。
    await setting.replace(ns("free-form"), { providers: { gamma: {} } });

    // 守卫：`baseOf(ns) === undefined` 必须**不剪**。把 base 兜底成 `{}` 的人会让这条红。
    expect(setting.snapshot()["free-form"]).toEqual({ providers: { gamma: {} } });
  });

  test("把 `describe` 的 `value` 原样抄回 ⇒ 用户层为空（base 与 user 同形，不产生假差异）", async () => {
    const root = await makeRoot();
    registeredBase = BASE;
    const app = await boot(root, [FakeLayered]);
    const setting = app.get(Setting);

    // 这是上游前端最可能做的动作：读到的生效值整段抄回来提交。
    // `base` 是装配层的**原始** config（未经上游 `Config` 规范化：适配行不继承上游的 `static Config`），
    // 用户提交的也是原始值，所以两边同形；不同形的话这里会留下「看起来不等、其实等价」的残渣。
    const described: unknown = await app
      .get(RemoteHandlers)
      .invoke("settings/describe", {});
    const view = namespaceViewOf(described, NS);
    if (view === undefined) throw new Error("settings/describe 里没有被测命名空间的视图");

    await setting.replace(ns(NS), view.value);

    expect(Object.hasOwn(setting.snapshot(), NS)).toBe(false);
  });

  test("有 schema 默认、没有装配层 ⇒ 减数是默认层：与默认等值的键不进文档", async () => {
    const root = await makeRoot();
    // 这个 ns **没有**装配层，但有 schema 默认：减数是默认层（不是空）。
    const app = await boot(root, [FakeDefaults]);
    const setting = app.get(Setting);

    // 与 schema 默认逐字相同 ⇒ 没有差异 ⇒ 不落盘。
    await setting.replace(ns(DEFAULTS_NS), { preference: "system" });
    expect(Object.hasOwn(setting.snapshot(), DEFAULTS_NS)).toBe(false);

    // 与默认不同 ⇒ 进用户层；生效值仍是默认 ⊕ 用户层。
    await setting.replace(ns(DEFAULTS_NS), { preference: "dark" });
    expect(setting.snapshot()[DEFAULTS_NS]).toEqual({ preference: "dark" });
    expect(setting.snapshot()[DEFAULTS_NS]).not.toHaveProperty("fontSize");
  });

  test("用户层只含一个 provider ⇒ 行 mount 拿到的 config 里装配层的另一个仍在", async () => {
    const root = await makeRoot();
    registeredBase = BASE;
    const first = await boot(root, [FakeLayered]);
    // 用户层里只有 `alpha`（`beta` 与 base 相同，diff 化后不该出现在文档里）。
    await first.get(Setting).replace(ns(NS), {
      providers: { alpha: { baseURL: "https://alpha.changed" } },
    });
    await first.dispose();

    // 重启：`settingRow` 读持久化值、合进行 config、再 mount。
    mounted.length = 0;
    await boot(root, [...provide([FakeMountedRow])(configure(FakeMountedRow, BASE))]);

    // 浅合并 `{ ...rowConfig, ...persisted }` 会把 `providers` 整段换掉：`beta` 从**运行期**消失。
    expect(mounted.at(-1)).toEqual({
      providers: {
        alpha: { baseURL: "https://alpha.changed" },
        beta: { baseURL: "https://beta.v1" },
      },
      other: "base",
    });
  });
});
// `diffTree` 与 `mergeTree` 是**对偶的一对**：光靠注释约束（「改一个必须改另一个」）守不住，
// 这里用一张固定样例表的属性断言把它们锁在一起。样例表而不是随机：这个仓里不可复现的失败最难查。
describe("`diffTree` 是 `mergeTree` 的逆运算", () => {
  /** 覆盖八类边界 + 两点补充（两边都空对象、同名不同类型）的固定样例。 */
  const CASES: readonly {
    readonly name: string;
    readonly lower: Record<string, unknown>;
    readonly user: Record<string, unknown>;
  }[] = [
    { name: "嵌套对象", lower: { a: { b: 1, c: 2 } }, user: { a: { b: 1, c: 3 } } },
    { name: "数组等长", lower: { a: [1, 2] }, user: { a: [1, 3] } },
    { name: "数组不等长", lower: { a: [1, 2] }, user: { a: [1] } },
    { name: "标量", lower: { a: 1 }, user: { a: 2 } },
    { name: "lower 有、user 没有", lower: { a: 1, b: 2 }, user: { a: 1 } },
    { name: "user 有、lower 没有", lower: { a: 1 }, user: { a: 1, b: 2 } },
    { name: "lower 为空对象", lower: {}, user: { a: { b: 1 } } },
    { name: "user 为空对象（⇒ diff 为空 ⇒ 调用方删键）", lower: { a: 1 }, user: {} },
    { name: "两边都是空对象", lower: {}, user: {} },
    { name: "同名不同类型：lower 是对象、user 是标量", lower: { a: { b: 1 } }, user: { a: 2 } },
    { name: "值恰等于 lower 的叶子", lower: { a: { b: 1 } }, user: { a: { b: 1 } } },
    {
      name: "整表与嵌套混合",
      lower: { p: { x: { m: [1, 2] } }, q: 1 },
      user: { p: { x: { m: [1] } } },
    },
  ];

  test("`mergeTree(lower, diffTree(lower, user))` 恒等于 `mergeTree(lower, user)`", () => {
    for (const sample of CASES) {
      // 逐条断言（不是只断言总数）：失败时用例名里带得出是哪一档。
      expect(mergeTree(sample.lower, diffTree(sample.lower, sample.user)), sample.name).toEqual(
        mergeTree(sample.lower, sample.user),
      );
    }
  });

  test("`diffTree` 只留差异：与 lower 逐字相同的叶子不进结果", () => {
    expect(diffTree({ a: 1, b: { c: 2 } }, { a: 1, b: { c: 2 } })).toEqual({});
    expect(diffTree({ a: { b: 1, c: 2 } }, { a: { b: 1, c: 3 } })).toEqual({ a: { c: 3 } });
  });
});

describe("`settingRow` 模板的默认实现", () => {
  test("没有覆写 `settingDeps()` 时装配期当场报，文案点出模板与缺的成员", async () => {
    // 编译期不再强制（`abstract` 会让返回类型无法落到 `T`），所以这条钉住「漏写一定在装配期炸」。
    const root = await makeRoot();
    const failure: unknown = await boot(root, [BareMountedRow]).catch((error: unknown) => error);
    expect(String(failure), "装配期必须当场报").toMatch(/没有实现/u);
    expect(String(failure), "文案要点出模板").toMatch(/settingRow/u);
    expect(String(failure), "文案要点出缺的成员").toMatch(/settingDeps\(\)/u);
  });
});
