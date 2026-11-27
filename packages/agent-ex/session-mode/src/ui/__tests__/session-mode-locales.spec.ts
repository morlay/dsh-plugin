// 判据：本包的字典行**活过自己的 fiber**——行卸载时上游 `locale` 注册表里不许留这一份。
//
// 上游 `register` 对同一 namespace + locale 二次注册会抛（`client/locale/src/client/index.ts:420-422`），
// 所以「注册了没撤」在下一次挂载本面时就是你看到的那句
// `locale namespace "<ns>" already has locale "zh"`。
//
// 与 `session-rdb` 的 `ui.provide.spec.dom.ts` 第二条断言同形：那一条盯的是「我们 provide 的行随 fiber 走」，
// 这一条盯的是「我们**没有** provide、由上游注册表持有的字典也必须走」。
import { bootstrapApplication } from "@morlay/zephyr";
import { describe, expect, test } from "@morlay/zephyr/testing";
import { Locale } from "@morlay/zephyr-app/client";
import { LOCALE_NS } from "../locales.ts";
import { SessionModeLocales } from "../session-mode-locales.contribution.ts";

/** 在场字典：namespace → 已注册的 locale（上游的 ns map 建了就不删，摘空之后仍以空集合在场）。 */
const dicts = new Map<string, Set<string>>();

/**
 * 上游 `locale` 的替身：`register(ns, dicts)` 同语义（重复抛、返回摘除 disposer）。
 *
 * `bind` / `getSnapshot` / `subscribe` 只被渲染期用到，装配期给同形占位即可。
 */
const localeStub = {
  register: (ns: string, entries: Readonly<Record<string, unknown>>): (() => void) => {
    const locales = dicts.get(ns) ?? new Set<string>();
    dicts.set(ns, locales);
    for (const locale of Object.keys(entries)) {
      if (locales.has(locale)) {
        throw new Error(`locale namespace "${ns}" already has locale "${locale}"`);
      }
    }
    for (const locale of Object.keys(entries)) locales.add(locale);
    return () => {
      const owner = dicts.get(ns);
      if (owner === undefined) return;
      for (const locale of Object.keys(entries)) owner.delete(locale);
    };
  },
  bind: () => (key: string) => key,
  getSnapshot: () => ({ revision: 0 }),
  subscribe: () => () => {},
};

/** 在场字典的快照（locale 排序，便于整份比对）。 */
function liveDictionaries(): Record<string, string[]> {
  return Object.fromEntries([...dicts].map(([ns, locales]) => [ns, [...locales].sort()]));
}

describe("sessionMode 字典行", () => {
  test("挂载时注册一份，dispose 之后归零", async () => {
    const app = await bootstrapApplication({
      providers: [{ provide: Locale, useValue: localeStub }, SessionModeLocales],
    });
    expect(liveDictionaries()).toEqual({ [LOCALE_NS]: ["en", "zh"] });
    await app.dispose();
    // 留着这一份 = 下一次挂载本面时撞单占规则（同一 namespace 的文案只许有一个主人）。
    expect(liveDictionaries()).toEqual({ [LOCALE_NS]: [] });
  });
});
