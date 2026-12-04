// 两份纯函数：配置 + 会话覆盖 → 生效配置；面板草稿 → 会话覆盖差异。
// 会话覆盖是**全量**的一份 `ModeConfig`，不是字段级 merge——面板的 ViewModel 就是它。
import type { ModeConfig } from "./mode-config.ts";

export function resolveModeConfig(config: ModeConfig, session: ModeConfig | undefined): ModeConfig {
  return structuredClone(session ?? config);
}

// 全量比较：不同 → 整份 ViewModel 作为覆盖；相同 → 没有覆盖。
export function diffModeConfig(config: ModeConfig, view: ModeConfig): ModeConfig | undefined {
  return JSON.stringify(config) === JSON.stringify(view) ? undefined : structuredClone(view);
}

// 面板草稿：三态按"组引用 / 条目 id"记录；`unset` = 从两边名单里都移除。
export interface ModeDraft {
  readonly lists?: Readonly<
    Record<"tools" | "skills" | "policies", Readonly<Record<string, "allow" | "deny" | "unset">>>
  >;
  readonly persona?: { prefix: string; suffix: string } | null;
  readonly switches?: Readonly<Record<string, boolean | null>>;
}

// 面板的三个开关项：`ModeConfig` 里的三个布尔字段（面板"注入面"一节的三行就是它们）。
const SWITCH_KEYS = ["instructions", "skills", "runtimeContext"] as const;

type SwitchKey = (typeof SWITCH_KEYS)[number];

function isSwitchKey(key: string): key is SwitchKey {
  return (SWITCH_KEYS as readonly string[]).includes(key);
}

// 一份**可写**的 `ModeConfig`：字段本身是 readonly，改的方式是整份换值（不是改字段里的条目）。
type MutableModeConfig = { -readonly [K in keyof ModeConfig]: ModeConfig[K] };

// ViewModel 的修改 → 符合预期的 `ModeConfig`（`defaults` 是"回到默认"时的取值基座）。
export function applyDraft(
  config: ModeConfig,
  draft: ModeDraft,
  defaults?: ModeConfig,
): ModeConfig {
  const view: MutableModeConfig = structuredClone(config);
  const lists = [
    ["tools", "allowTools", "denyTools"],
    ["skills", "allowSkills", "denySkills"],
    ["policies", "allowPolicies", "denyPolicies"],
  ] as const;
  for (const [kind, allowKey, denyKey] of lists) {
    const allow = new Set<string>(view[allowKey]);
    const deny = new Set<string>(view[denyKey]);
    for (const [id, value] of Object.entries(draft.lists?.[kind] ?? {})) {
      if (value === "deny") deny.add(id);
      else if (value === "allow") {
        deny.delete(id);
        // 空白名单 = 全放行：点"允许"只从 deny 里移除，不写 allow（写了就把配置变成"只允许它"）。
        if (allow.size > 0) allow.add(id);
      } else {
        allow.delete(id);
        deny.delete(id);
      }
    }
    view[allowKey] = [...allow];
    view[denyKey] = [...deny];
  }
  if (draft.persona !== undefined && draft.persona !== null) view.persona = draft.persona;
  for (const [key, value] of Object.entries(draft.switches ?? {})) {
    if (!isSwitchKey(key)) continue;
    if (value !== null) view[key] = value;
    else if (defaults !== undefined) view[key] = defaults[key];
  }
  return view;
}
