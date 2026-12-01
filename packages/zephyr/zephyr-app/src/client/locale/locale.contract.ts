// 语言目录契约（上游 `dsh-client-locale` 的 `locale` 服务）：layout、theme、shortcuts 按名字读它。
//
// 这里**不搬上游的类型表**：上游的 `register(ns, …)` 要求 `ns` 是全局 `LocaleNamespaceMap` 的键，
// 各包靠 `declare module` 往里加——那是把字典名做成了全局状态（任何新命名空间都要改别人的类型表）。
// 本仓的契约按**运行时契约**声明：命名空间就是字符串，字典就是「语言 → 键值」。
// 与上游行的兼容由实现保证（`LocaleDefault` 的 face 就是上游实例，签名在运行时一致）。
import type {
  LocaleRuntime,
  LocaleSnapshot as UpstreamLocaleSnapshot,
} from "@deepseek-ai/dsh-client-locale/client";
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app/contract";

/** 一份字典：语言 → 键值。 */
export type LocaleDict = Record<string, string>;

/** 可注册的字典表：语言 → 字典。 */
export type LocaleDicts = Record<string, LocaleDict>;

/**
 * 当前语言与目录快照：**直接取上游类型**，不手抄。
 *
 * 手抄过一次，错在 `locales`：上游是 `readonly LocaleDefinition[]`（`{ id, label, fallback? }` 对象数组，
 * `ui-locale/src/client/index.ts:79`），契约曾写成 `readonly string[]`——消费方按契约读会把对象当字符串用，
 * 而类型上不会报错（`as string` 一路静默）。`active` 同理是带 brand 的 `LocaleId`。
 */
export type LocaleSnapshot = UpstreamLocaleSnapshot;

@Injectable({ name: "locale" })
export abstract class Locale {
  /**
   * 注册一份字典，返回注销函数。
   *
   * 上游是「typed 双参 + 三参单语言」**双重重载**（`ui-locale/src/client/index.ts:390-404`）；我们只声明
   * 二参那一档。三参形态靠 `register(ns, dicts)` 表达（上游运行期实现 `:404` 接受同一形状：
   * `localeOrDicts` 是对象就整表注册）。
   *
   * **不照抄重载的理由见本文件头注**：上游那一档要求 `ns` 落在全局 `LocaleNamespaceMap` 里，
   * 照抄等于把那套字典名全局状态搬进来。所以 `register` 在两个守卫里都被 `Omit` 掉（见文件末尾）。
   */
  abstract register(ns: string, dicts: LocaleDicts): () => void;

  /** 取某个命名空间的翻译函数。 */
  abstract bind(ns: string): (key: string) => string;

  /** 读当前不可变快照（两次变化之间引用稳定）。 */
  abstract getSnapshot(): LocaleSnapshot;

  /** 订阅快照变化（切语言或字典注册都会通知）。 */
  abstract subscribe(listener: () => void): () => void;

  /** 读当前不可变快照（与 {@link getSnapshot} 同一个读数；上游两个名字并存）。 */
  abstract getLocale(): LocaleSnapshot;

  /** 切当前语言——用户偏好的**唯一写入口**；未注册的 id 抛错。 */
  abstract setLocale(id: string): void;

  /** 往共享目录加一门可选语言，返回注销函数（上游：`ui-locale/src/client/index.ts:276`）。 */
  abstract addLanguage(input: Parameters<LocaleRuntime["addLanguage"]>[0]): () => void;

  /** 按当前语言的回退链解析包内文案（上游：`:215`）。 */
  abstract resolveText(text: Parameters<LocaleRuntime["resolveText"]>[0]): string;
}

/**
 * 方向①（上游有、我们缺）：上游 `LocaleRuntime` 有而契约没列的成员，在这里报出来。
 *
 * 面取上游**服务类**（`ctx.locale` 的运行期类型），不是窄接口：上游行按类面用。
 * `register` 单独排除，理由见它的注释与文件头注——那是**明确的取舍**，不是漏。
 */
export type LocaleCovered = AssertTrue<
  AssertCoveredStrict<Omit<LocaleRuntime, "register">, Omit<Locale, "register">>
>;

/** 方向②（我们多、上游没有）：契约多出来的成员，在这里报出来。`register` 的排除同方向①。 */
export type LocaleNoExtra = AssertTrue<
  AssertCoveredStrict<Omit<Locale, "register">, Omit<LocaleRuntime, "register">>
>;
