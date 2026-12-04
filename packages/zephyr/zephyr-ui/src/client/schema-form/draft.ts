// 暂存式草稿模型：编辑先落草稿，`save()` 是唯一的写盘点（先过整段校验，schema 挡下的值不发请求）。
//
// 「已覆盖」由用户层 presence 决定（值恰好等于默认值也算覆盖）；本模块与渲染无关，文案与控件形状在 `fields/`。

import type { SettingsPathOpView } from "@deepseek-ai/dsh-api-remotes/client";
import { createSnapshotStore, type SnapshotStore } from "@deepseek-ai/dsh-client-store";
import type { ConfigForm, ConfigFormSnapshot } from "@deepseek-ai/dsh-client-ui-settings/client";
import type { SettingsFormShell } from "@deepseek-ai/dsh-client-ui-primitives/client";
import { emptyValueOf, fieldsOf, readPath, seekNode, type FieldNode } from "./schema-node.ts";

/**
 * 值是不是可按 key 读的对象（`draft.ts` 读的都是上游给的外部形状）。
 * @param value - 任意值。
 * @returns 是不是对象。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * 把解析出来的值收成 wire 的 JSON 面（`SettingsPathOpView.value` 要的是 JSON）。
 *
 * `parseFor` 给的是 `unknown`（各类型的解析结果）：写盘前在这里判一遍 JSON 形状，
 * 不合法的值当场抛（比把非 JSON 值发给宿主、在那边被 schema 拒掉更早、更清楚）。
 * @param value - 解析结果。
 * @returns 同一个值（按 JSON 看）。
 * @throws 它不是 JSON 值。
 */
/** wire 的 `set` 写入值类型（从 `SettingsPathOpView` 派生，不新引依赖）。 */
type JsonValue = Extract<SettingsPathOpView, { op: "set" }>["value"];

function jsonValueOf(value: unknown): JsonValue {
  if (!isJsonValue(value)) throw new TypeError("[zephyr-ui] 字段值不是 JSON：写不进配置");
  return value;
}

/**
 * 判据：值是不是 JSON 值。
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
 * 读一个属性 / symbol 键（外部形状的读口）。
 * @param holder - 任意值。
 * @param key - 键。
 * @returns 读到的值。
 */
function propertyOf(holder: unknown, key: PropertyKey): unknown {
  return isRecord(holder) || typeof holder === "function" ? Reflect.get(holder, key) : undefined;
}

// 命名空间段（一段配置）的值。
export type Section = Record<string, unknown>;

// 文本草稿的解析结果：控件把用户输入交给保存那一刻解析。
export type TextParseResult =
  // 得到一个值。
  | { kind: "value"; value: unknown }
  // 这段文本不产生写（例如 secret 留空＝保留已存的值）。
  | { kind: "skip" }
  // 不是这个字段接受的值：留在屏幕上并挡住保存。
  | { kind: "invalid"; message: string };

// 控件给文本草稿的解析规则。
export type TextParse = (text: string) => TextParseResult;

// 整段校验失败：消息 + 它落在哪一层（页面把消息画在**出错的那一行**上）。
export interface ValidationFailure {
  // 面向用户的消息（已去掉 schemastery 拼的 `$…` 位置前缀）。
  message: string;
  // 具体路径（段根起）；空数组表示错误在整段上。
  path: readonly string[];
}

// 把校验器抛出的错误收成一条失败：路径取 `options.path`，并去掉 schemastery 拼的 `$…` 位置前缀。
export function failureOf(error: unknown): ValidationFailure {
  const raw = error instanceof Error ? error.message : String(error);
  // 校验器抛的错上带着 `options.path`（schemastery 的约定）：按名字读，形状不对就当没有路径。
  const options = propertyOf(error, "options");
  const segments = propertyOf(options, "path");
  const path = (Array.isArray(segments) ? segments : [])
    .filter(
      (segment: unknown): segment is string | number =>
        typeof segment === "string" || typeof segment === "number",
    )
    .map(String);
  const message = raw.replace(/^\$\S*\s/, "").trim();
  return { message: message === "" ? raw : message, path };
}

// 一字段的草稿。
type DraftEdit =
  // 控件已经给出合法值（开关、选择器、数字步进、增删项）。
  | { kind: "value"; value: unknown }
  // 文本输入：`parse` 在保存时跑，解析失败挡住保存。
  | { kind: "text"; text: string; parse: TextParse }
  // 恢复默认：把字段交回组成层（用户层没有它时不算写）。
  | { kind: "clear" }
  // 移除：无条件 unset（数组项与字典键，host 语义是删掉这一项）。
  | { kind: "drop" };

// 一字段渲染时要读的状态。
export interface DraftFieldState {
  // 控件要显示的值：草稿优先，否则生效层。
  value: unknown;
  // 文本草稿（文本控件显示它而不是重新格式化值）。
  text: string | undefined;
  // 草稿不合法时的消息（控件显示，同时挡住保存）。
  invalid: string | undefined;
  // 保存后这一字段是否会留下用户层条目。
  overridden: boolean;
  // 这一字段在本页有还没保存的编辑（页面上给它一处高亮与一个「撤回」）。
  staged: boolean;
}

// 模型要读要写的那个命名空间。
export type DraftScope = ConfigForm<Section>;

// 构造参数。
export interface SchemaDraftOptions {
  scope: DraftScope;
  // 段根的字段树（`projectNode` 的结果）：增删项要按它取节点默认值。
  root: FieldNode;
  // 整段校验：返回失败（消息 + 位置），或 `undefined`。
  validate: (value: Section) => ValidationFailure | undefined;
}

// 一条草稿编辑要写的 op（`undefined` 表示这条草稿不该产生写）。
interface PlannedWrite {
  op: SettingsPathOpView | undefined;
}

// 一页配置的草稿。一个命名空间一个实例：它订阅共享配置表单，投影给渲染层读。
export class SchemaDraftModel {
  readonly #scope: DraftScope;
  #root: FieldNode;
  readonly #validate: (value: Section) => ValidationFailure | undefined;
  readonly #staged = new Map<string, { path: readonly string[]; edit: DraftEdit }>();
  readonly #listeners = new Set<() => void>();
  readonly #unsubscribe: () => void;
  #baseline: ConfigFormSnapshot<Section> | undefined;
  #saving = false;
  #failed = false;
  #violation: ValidationFailure | undefined;

  constructor(options: SchemaDraftOptions) {
    this.#scope = options.scope;
    this.#root = options.root;
    this.#validate = options.validate;
    this.#unsubscribe = this.#scope.subscribe(() => {
      this.#publish();
    });
  }

  // 换一份字段树：schema 可能随 describe 变，控制器每次投影同步一次（增删项按它取节点默认值）。
  setRoot(root: FieldNode): void {
    this.#root = root;
  }

  // 观察草稿与读数的变化；返回取消订阅。
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  // 投影一份读数给渲染层；返回渲染层按选择器读的 store。
  bind<S>(project: () => S): SnapshotStore<S> {
    const store = createSnapshotStore(project());
    this.subscribe(() => {
      store.set(project());
    });
    return store;
  }

  // 表单级状态（与上游 `SettingsForm` 的壳同形）：可用性、可写性、脏、非法、保存中、上次保存失败。
  shell(): SettingsFormShell {
    const { writes, blocked } = this.#plan();
    return {
      available: this.#scope.getSnapshot().status === "ready",
      writable: this.#scope.getSnapshot().writable,
      dirty: writes.some((item) => item.op !== undefined) || blocked,
      invalid: blocked || this.#violation !== undefined,
      saving: this.#saving,
      failed: this.#failed,
    };
  }

  // 保存前的整段校验（保存被 schema 挡下时非空）。
  violation(): ValidationFailure | undefined {
    return this.#violation;
  }

  // 读一个字段的草稿状态：容器值要跟着别处的草稿走（判别式 union 的选支就是容器值），所以传了 `preview` 就用它。
  field(path: readonly string[], preview?: Section): DraftFieldState {
    const snapshot = this.#scope.getSnapshot();
    const staged = this.#staged.get(pathKey(path));
    const stored = hasPath(snapshot.user, path);
    if (staged === undefined) {
      return {
        value: readPath(preview ?? snapshot.value, path),
        text: undefined,
        invalid: undefined,
        overridden: stored,
        staged: false,
      };
    }
    switch (staged.edit.kind) {
      case "value":
        return {
          value: staged.edit.value,
          text: undefined,
          invalid: undefined,
          overridden: true,
          staged: true,
        };
      case "text": {
        const parsed = staged.edit.parse(staged.edit.text);
        return {
          value: parsed.kind === "value" ? parsed.value : readPath(snapshot.value, path),
          text: staged.edit.text,
          invalid: parsed.kind === "invalid" ? parsed.message : undefined,
          overridden: true,
          staged: true,
        };
      }
      case "clear":
        return {
          value: readPath(snapshot.base, path),
          text: undefined,
          invalid: undefined,
          overridden: false,
          staged: true,
        };
      case "drop":
        return {
          value: undefined,
          text: undefined,
          invalid: undefined,
          overridden: false,
          staged: true,
        };
    }
    // 草稿编辑的四种 `kind` 已穷尽（`never` 让新增 kind 在编译期红）：到这里 fail loud，不静默返回空态。
    const exhausted: never = staged.edit;
    throw new Error(`schema-form draft: 未知的草稿编辑 kind ${String(exhausted)}`);
  }

  // 暂存一个合法值。
  set(path: readonly string[], value: unknown): void {
    this.#stage(path, { kind: "value", value });
  }

  // 暂存一段文本，保存时才解析（解析失败给消息并挡住保存）。
  setText(path: readonly string[], text: string, parse: TextParse): void {
    this.#stage(path, { kind: "text", text, parse });
  }

  // 暂存「恢复默认」。
  clear(path: readonly string[]): void {
    this.#stage(path, { kind: "clear" });
  }

  // 追加一个数组项，值取该项节点的默认值。
  appendItem(path: readonly string[]): void {
    const node = seekNode(this.#root, path);
    if (node?.type !== "array") return;
    const current = readPath(this.preview(), path);
    const index = Array.isArray(current) ? current.length : 0;
    this.set([...path, String(index)], emptyValueOf(node.item));
  }

  // 移除一个数组项。
  removeItem(path: readonly string[], index: number): void {
    this.#stage([...path, String(index)], { kind: "drop" });
  }

  // 给一层加一项（值取它的默认值）：字典认任意键，对象只认 schema 声明过的字段（没声明的键 host 会挡下，直接不写）。
  addKey(path: readonly string[], key: string): void {
    const node = seekNode(this.#root, path);
    if (node === undefined) return;
    if (node.type === "dict") {
      this.set([...path, key], emptyValueOf(node.valueNode));
      return;
    }
    const field = fieldsOf(node).find((candidate) => candidate.key === key);
    if (field === undefined) return;
    this.set([...path, key], emptyValueOf(field));
  }

  // 删一个字典键。
  removeKey(path: readonly string[], key: string): void {
    this.#stage([...path, key], { kind: "drop" });
  }

  // 撤销一个字段的草稿（回到它当前的生效值）——行内编辑取消时用。
  revert(path: readonly string[]): void {
    if (!this.#staged.delete(pathKey(path))) return;
    this.#failed = false;
    this.#violation = undefined;
    this.#publish();
  }

  // 丢弃全部草稿，回到 host 的读数。
  discard(): void {
    if (this.#staged.size === 0 && !this.#failed && this.#violation === undefined) return;
    this.#staged.clear();
    this.#baseline = undefined;
    this.#failed = false;
    this.#violation = undefined;
    this.#publish();
  }

  // 把全部草稿写成一次带 revision 栅栏的提交：落盘与否读回来决定（host 是值是否被接受的唯一权威），
  // 没落盘的保存保留草稿让用户改，而不是在这里预测。
  async save(): Promise<void> {
    const snapshot = this.#scope.getSnapshot();
    if (this.#saving || !snapshot.writable) return;
    const { writes, blocked } = this.#plan();
    if (blocked) return;
    const ops = writes.flatMap((item) => (item.op === undefined ? [] : [item.op]));
    if (ops.length === 0) {
      this.#violation = undefined;
      this.#publish();
      return;
    }
    const failure = this.#validate(applyOps(snapshot.value ?? {}, ops));
    if (failure !== undefined) {
      this.#violation = failure;
      this.#publish();
      return;
    }
    this.#violation = undefined;
    this.#saving = true;
    this.#failed = false;
    this.#publish();
    try {
      const landed = await this.#scope.mutate(ops, this.#baseline?.revision);
      if (landed) {
        this.#staged.clear();
        this.#baseline = undefined;
      }
      this.#failed = !landed;
    } catch {
      this.#failed = true;
    } finally {
      this.#saving = false;
      this.#publish();
    }
  }

  // 释放对共享配置表单的订阅。
  dispose(): void {
    this.#unsubscribe();
    this.#listeners.clear();
  }

  // 每条草稿这一轮会写什么；被 schema 挡下的草稿没有 op，但仍然是脏的。
  #plan(): { writes: PlannedWrite[]; blocked: boolean } {
    const snapshot = this.#scope.getSnapshot();
    const writes: PlannedWrite[] = [];
    let blocked = false;
    for (const { path, edit } of this.#staged.values()) {
      if (edit.kind === "drop") {
        writes.push({ op: { op: "unset", path: [...path] } });
        continue;
      }
      if (edit.kind === "clear") {
        if (hasPath(snapshot.user, path)) writes.push({ op: { op: "unset", path: [...path] } });
        continue;
      }
      const parsed =
        edit.kind === "value"
          ? { kind: "value" as const, value: edit.value }
          : edit.parse(edit.text);
      if (parsed.kind === "invalid") {
        blocked = true;
        continue;
      }
      if (parsed.kind === "skip") continue;
      const current = readPath(snapshot.value, path);
      if (sameValue(current, parsed.value)) continue;
      writes.push({ op: { op: "set", path: [...path], value: jsonValueOf(parsed.value) } });
    }
    return { writes, blocked };
  }

  // 生效值套上本轮草稿后的段值：字段树按它展开（追加的数组项立刻出现），整段校验也看它。
  preview(): Section {
    const ops = this.#plan().writes.flatMap((item) => (item.op === undefined ? [] : [item.op]));
    return applyOps(this.#scope.getSnapshot().value ?? {}, ops);
  }

  #stage(path: readonly string[], edit: DraftEdit): void {
    this.#baseline ??= this.#scope.getSnapshot();
    this.#staged.set(pathKey(path), { path: [...path], edit });
    this.#failed = false;
    this.#violation = undefined;
    this.#publish();
  }

  #publish(): void {
    for (const listener of this.#listeners) listener();
  }
}

// 深比较：值相等就不写（避免把「改回原值」也当成一次写）。
function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null)
    return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

// 路径的 map 键。
function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

// 路径末段是否在用户层里存在（覆盖判据）。
function hasPath(root: unknown, path: readonly string[]): boolean {
  if (path.length === 0) return root !== undefined;
  const parent = readPath(root, path.slice(0, -1));
  const leaf = path[path.length - 1] ?? "";
  if (Array.isArray(parent)) return Number(leaf) < parent.length;
  if (typeof parent !== "object" || parent === null) return false;
  return leaf in parent;
}

// 把一组 op 套到一个段值上（本地读数用，不写 host）。
function applyOps(section: Section, ops: readonly SettingsPathOpView[]): Section {
  const next = structuredClone(section);
  for (const op of ops) {
    const parent = readPath(next, op.path.slice(0, -1));
    const leaf = op.path[op.path.length - 1] ?? "";
    if (Array.isArray(parent)) {
      if (op.op === "set") parent[Number(leaf)] = op.value;
      else parent.splice(Number(leaf), 1);
      continue;
    }
    if (!isRecord(parent)) continue;
    if (op.op === "set") parent[leaf] = op.value;
    else Reflect.deleteProperty(parent, leaf);
  }
  return next;
}

// 一个新子节点的初值：字段树的读法在 `schema-node.ts`（变体切换也要它）。
export { emptyValueOf } from "./schema-node.ts";
