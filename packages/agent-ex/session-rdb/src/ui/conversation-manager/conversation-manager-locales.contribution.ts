// 本包字典的唯一注册处：上游 `locale.register` 对同一 namespace + locale 二次注册会抛，
// 所以页面视图与 nav 行都只经这里 `bind`，不各自注册。
import { inject, type Context } from "@morlay/zephyr";
import { Locale, Slot, SlotContribution } from "@morlay/zephyr-app/client";
import { NS, en, zh } from "./locales.ts";
import type { ConversationManagerTranslate } from "./locales.ts";

export type { ConversationManagerTranslate };

// 字典面按结构使用：字典名只在本包注册，不扩张上游的 namespace 类型表。
//
// `register` 的返回值**必须**是上游那个 disposer（`:390-441`）：行卸载时上游注册表里不许留这一份。
interface Dictionaries {
  register(
    ns: string,
    dicts: Readonly<Record<string, Readonly<Record<string, string>>>>,
  ): () => void;
  bind(ns: string): ConversationManagerTranslate;
}

@Slot({})
export class ConversationManagerLocales extends SlotContribution {
  private readonly locale = inject(Locale) as unknown as Dictionaries;

  override onInit(ctx: Context): void {
    // 字典注册在**上游**的注册表里：本行卸载时它不会自己走，必须记进基类的回滚（`own`）。
    this.own(this.locale.register(NS, { zh, en }));
    // 基类要从**本行 ctx 的属性读**拿槽注册面（撤销归属靠它），所以 ctx 必须原样转发。
    super.onInit(ctx);
  }

  /** 本包字典绑定后的翻译座。 */
  t(): ConversationManagerTranslate {
    return this.locale.bind(NS);
  }
}
