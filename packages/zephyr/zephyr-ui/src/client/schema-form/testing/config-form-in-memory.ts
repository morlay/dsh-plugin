// 测试用的共享配置表单：内存里模拟 host 的读写两层（快照 / 订阅 / 一次带 revision 栅栏的写）。
//
// 它让控制器与草稿模型的用例不碰远程面、不碰装配，只盯「草稿怎么变成写」与「状态怎么投影」。

import type { SettingsPathOpView } from "@deepseek-ai/dsh-api-remotes/client";
import type { ConfigForm, ConfigFormSnapshot } from "@deepseek-ai/dsh-client-ui-settings/client";

// 命名空间段的值。
export type Section = Record<string, unknown>;

/** wire 的 `set` 写入值类型（从 `SettingsPathOpView` 派生）。 */
type JsonValue = Extract<SettingsPathOpView, { op: "set" }>["value"];

/**
 * 判据：值是不是 JSON 值（`as const` 的 JSON 面按同一条规则走一遍）。
 * @param value - 任意值。
 * @returns 是不是 JSON 值。
 */
function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return true;
  if (Array.isArray(value)) return value.every((item: unknown) => isJsonValue(item));
  if (!isRecord(value)) return false;
  return Object.values(value).every((item) => item === undefined || isJsonValue(item));
}

/**
 * 判据：值是不是可按 key 读的对象（本夹具读的都是用例给的外部形状）。
 * @param value - 任意值。
 * @returns 是不是对象。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 写盘的值：wire 的 `set` 要 JSON 面。
 *
 * 夹具按「调用方给什么就写什么」的口径走，但要**当场**拒绝非 JSON（否则那份非法值会漂到宿主侧
 * 的 schema 校验里，报错离用例很远）。
 * @param value - 调用方给的值。
 * @returns 同一个值（按 JSON 看）。
 * @throws 它不是 JSON 值。
 */
function jsonValueOf(value: unknown): JsonValue {
  if (!isJsonValue(value)) throw new TypeError("[zephyr-ui] 写入值不是 JSON");
  return value;
}


export class ConfigFormInMemory implements ConfigForm<Section> {
  // 每次保存发出的 path op（按保存顺序）。
  readonly writes: (readonly SettingsPathOpView[])[] = [];
  // 每次保存带的 revision 栅栏。
  readonly fences: (number | undefined)[] = [];
  // 让 host 拒绝下一次写。
  accepted = true;

  #snapshot: ConfigFormSnapshot<Section>;
  readonly #listeners = new Set<() => void>();

  constructor(overrides: Partial<ConfigFormSnapshot<Section>> = {}) {
    this.#snapshot = {
      status: "ready",
      value: {},
      base: {},
      user: undefined,
      writable: true,
      revision: 7,
      ...overrides,
    };
  }

  getSnapshot(): ConfigFormSnapshot<Section> {
    return this.#snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  set(field: string, value: unknown): Promise<boolean> {
    return this.mutate([{ op: "set", path: [field], value: jsonValueOf(value) }]);
  }

  unset(field: string): Promise<boolean> {
    return this.mutate([{ op: "unset", path: [field] }]);
  }

  mutate(ops: readonly SettingsPathOpView[], expectedRevision?: number): Promise<boolean> {
    this.writes.push(ops);
    this.fences.push(expectedRevision);
    if (!this.accepted) return Promise.resolve(false);
    const value = structuredClone(this.#snapshot.value ?? {});
    for (const op of ops) {
      const parent = op.path
        .slice(0, -1)
        .reduce<unknown>(
          (node, key) => (isRecord(node) ? node[key] : undefined),
          value,
        );
      const leaf = op.path[op.path.length - 1] ?? "";
      if (Array.isArray(parent)) {
        if (op.op === "set") parent[Number(leaf)] = op.value;
        else parent.splice(Number(leaf), 1);
      } else if (!isRecord(parent)) {
        // 路径中间不是表（旧值被改坏了）：这一笔跳过，不在这里造形状。
        continue;
      } else if (op.op === "set") {
        parent[leaf] = op.value;
      } else {
        Reflect.deleteProperty(parent, leaf);
      }
    }
    this.#snapshot = {
      ...this.#snapshot,
      value,
      user: value,
      revision: (this.#snapshot.revision ?? 0) + 1,
    };
    this.#publish();
    return Promise.resolve(true);
  }

  // 从外部改一次读数（模拟另一个界面或 host 的改动）。
  publish(overrides: Partial<ConfigFormSnapshot<Section>> = {}): void {
    this.#snapshot = { ...this.#snapshot, ...overrides };
    this.#publish();
  }

  #publish(): void {
    for (const listener of this.#listeners) listener();
  }
}