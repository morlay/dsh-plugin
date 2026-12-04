// 一行的配置页：官方表单壳（保存 / 丢弃 / 只读 / 不可用）+ 行式 JSON 结构编辑器 + 字段槽。
//
// 每个可渲染的行注册项经 `renderFactorySlot('settings.schema-form.form', …)` 渲染这个 Factory，字段槽因此只需在
// Factory 的 `children` 里声明一次（slots 的 children 声明 per key 唯一，而本包给每个行都注册了一项）。

import { useSyncExternalStore, type ReactNode } from "react";
import {
  SettingsForm,
  type SettingsFormLabels,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import { Editor } from "./Editor.tsx";
import { parseFor } from "./fields.tsx";
import type {
  SchemaFieldOwnerProps,
  SchemaFormComponentProps,
  SchemaFormProps,
} from "./slot-contract.ts";

/** 字段槽的 key（上游 keyed 泛型的约束：本包只声明了这一个）。 */
type FieldSlotKey = Parameters<SchemaFormComponentProps["renderSlotChain"]>[0];

/**
 * `SchemaForm` **真正读的** props：本行的 `SchemaFormProps` + 槽渲染面。
 *
 * 上游派生的 `SchemaFormComponentProps` 还带一整份标准 props（文档 / 资源 / 主题 hook）——
 * 表单壳不读它们（渲染体只拼字段行）。按「读了什么就声明什么」写，测试因此不必伪造那十几个 hook，
 * 而注册处传完整 props 仍然合法（形参更宽的那一侧永远能收下更多）。
 */
export type SchemaFormNeededProps = SchemaFormProps & {
  /** 本包字典的翻译函数（`SchemaFormComponentProps["t"]` 的同一份）。 */
  readonly t: SchemaFormComponentProps["t"];
  /**
   * 渲染一个字段槽：本壳只按**字段路径**调它一次，keyed 泛型签名在这里没有收益（那是注册面的推断需要），
   * 所以按实际用法声明形参——注册处传完整 props 仍然合法（更宽的那一侧永远收得下）。
   * @param key - 槽 key（字段路径）。
   * @param owner - 该字段的 owner props。
   * @param opts - 渲染选项（`fallback` 是空态节点）。
   * @returns 渲染结果。
   */
  readonly renderSlotChain: (
    // key 取上游那个 keyed 泛型的**约束**（本包只声明了一个字段槽），调用点因此仍按字面量收窄；
    // 用例里的箭头由上下文给出同一个类型。
    key: FieldSlotKey,
    owner: SchemaFieldOwnerProps,
    opts?: { readonly fallback?: ReactNode },
  ) => ReactNode;
};
import css from "./schema-form.module.css";
import { SchemaFieldDefault } from "./value.tsx";

// 渲染一行的配置页。
export function SchemaForm(props: SchemaFormNeededProps): ReactNode {
  const { ns, face, t, resolveText, renderSlotChain } = props;
  const store = face.hooks.schemaForm;
  const state = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.getSnapshot(),
  );
  const labels: SettingsFormLabels = {
    unavailable: t("unavailable"),
    readOnly: t("readOnly"),
    saveFailed: t("saveFailed"),
    save: t("save"),
    saving: t("saving"),
  };
  if (!state.configured)
    return (
      <p className={css.hint} role="status">
        {t("noSchema")}
      </p>
    );
  return (
    <SettingsForm
      labels={labels}
      state={state}
      onSave={() => {
        face.save();
      }}
      onDiscard={() => {
        face.discard();
      }}
    >
      <Editor
        ns={ns}
        state={state}
        face={face}
        t={t}
        resolveText={resolveText}
        renderField={(owner: SchemaFieldOwnerProps) =>
          renderSlotChain("settings.schema-form.field", owner, {
            fallback: <SchemaFieldDefault owner={{ ...owner, onEditText: withParse(owner, t) }} />,
          })
        }
      />
      {/* 本地整段校验挡下的保存要说出来：否则点保存"没有反应"看起来像按钮坏了。 */}
      {state.violation === undefined ? null : (
        <p className={css.hint} role="alert" data-violation="true">
          {t("notSaved", { message: state.violation.message })}
        </p>
      )}
    </SettingsForm>
  );
}

// 文本草稿的解析规则按字段类型给：行内编辑只上报原文，值在保存那一刻成形。
function withParse(
  owner: SchemaFieldOwnerProps,
  t: SchemaFormComponentProps["t"],
): SchemaFieldOwnerProps["onEditText"] {
  return (text, parse) => {
    owner.onEditText(text, parse ?? parseFor(owner.node, t));
  };
}
