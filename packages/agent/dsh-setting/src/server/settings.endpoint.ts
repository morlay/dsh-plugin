// `settings` 组的宿主实现：把配置文档投影成 UI（`ui-settings-*`）要的形状。
//
// 形状照上游 descriptor（`SettingsDescribeValue` / `SettingsNamespaceView`）：`value` 是**生效值**
// （schema 默认值 → **行 config（base）** → 用户层），`base` 是装配层 `configure(实现类, …)` 给的那一份，
// `user` 只放用户自己写的那一份。
//
// 三层都按 schema 的 `role('secret')` 脱敏，`secrets` 如实给出每个密钥位「有没有值」：密钥只写不读，
// UI 靠它渲染「已设置 / 未设置」，读回的永远是抹掉之后的树。
import { inject } from "@morlay/zephyr";
import { RemoteGroup } from "@morlay/zephyr-app/remote";
import { Setting, type SettingDocument } from "@morlay/zephyr-app";
import { SettingSchema, type ConfigSchema } from "@morlay/zephyr-app";
import type { RedactedSecret } from "@deepseek-ai/dsh-settings";
import type { SettingsNamespaceView, SettingsPathOpView } from "@deepseek-ai/dsh-settings/types";
import {
  effectiveValueOf,
  isSettingDocument,
  namespaceOf,
  redactSettingValue,
  settingsNamespaceOf,
  setPath,
  unsetPath,
} from "@morlay/dsh-setting";
import { SettingsEndpoint } from "@morlay/dsh-setting/endpoint";

// 视图与路径操作**就是上游那两个类型**（`@deepseek-ai/dsh-settings/types`）：手写一份只会多一处会漂的声明，
// 而且上游 `ui-settings` 的 `config-form` 用 `'base' in view` 判「是不是装配层给的」——两处声明迟早漂在那里。
type PathOp = SettingsPathOpView;
type NamespaceView = SettingsNamespaceView;
// 可序列化值：从上游视图字段派生，不为一处引新依赖。
type JsonValue = SettingsNamespaceView["schema"];

/** `settings` 组的宿主实现（继承契约：方法名 / wire 名 / 形参只有契约一处声明）。 */
@RemoteGroup({ loadTypertRemote: () => import("@deepseek-ai/dsh-api-settings-controller/remote") })
export class SettingEndpointDefault extends SettingsEndpoint {
  private readonly setting = inject(Setting);

  /** 各命名空间的配置 schema（provider 行注册；没注册的给最小 object schema）。 */
  private readonly schemas = inject(SettingSchema);

  /** revision 只用于让 UI 判断「这份视图旧不旧」；本装配没有并发写，按写入次数递增即可。 */
  private readonly revisions = new Map<string, number>();

  /**
   * 描述所有命名空间。
   *
   * 枚举的源头有两条：**已注册的 configurable provider 目录**（`llm.listConfigurableProviders()`）与
   * **已注册 schema 的命名空间**（`ui-theme` 这类不是 provider、但有 durable schema 的命名空间）。
   * 不是配置文档里已有的键：设置页按命名空间查视图（
   * `ui-settings-models/src/client/store.ts:250`），文件为空时也必须给出每一条（`value` 只有默认层）。
   * 与文件里多出来的键取并集，用户手写过的配置不会因为目录里没有 provider 而消失。
   */
  override async describe(): Promise<{
    writable: boolean;
    hasDocument: boolean;
    namespaces: NamespaceView[];
  }> {
    // 回**裸值**：上游客户端读的 `response.ok` 那一层是**桥与客户端面**包的（`faceOf` / `RemoteHandlersRpcBridge`）。
    // 宿主再包一层就是双包——客户端会读到 `{ ok, value: { ok, value } }`，`response.error.message` 直接炸。
    {
      const document = this.setting.snapshot();
      // 命名空间既可能以嵌套对象出现（`{"ui-theme": {"preference": "dark"}}`），也可能以**点号扁平键**
      // 出现（`{"ui-theme.preference": "dark"}`，上游 `SettingsForms` 的写法）。两种都归到同一个 ns。
      const names = new Set<string>([
        ...this.schemas.names(),
        ...Object.keys(document).map((key) => key.split(".")[0] ?? key),
      ]);
      const namespaces = [...names].map((ns) => this.viewOf(ns, namespaceOf(document, ns)));
      return { writable: true, hasDocument: true, namespaces };
    }
  }

  /**
   * 按路径改写一个命名空间。
   *
   * **单参数对象**：wire 上 `registerRemoteGroup` 只把整个 args 交给方法（命名参数已经在外面被
   * 折成一个对象），多参数签名在这里收不到 `ops`。
   * @param input - 命名空间键与 `set` / `unset` 序列。
   * @returns 改写后的视图。
   */
  override async mutate(ns: string, ops: readonly PathOp[]): Promise<NamespaceView> {
    {
      const document = this.setting.snapshot();
      const current = document[ns];
      const value: SettingDocument = isSettingDocument(current) ? structuredClone(current) : {};
      for (const op of ops) {
        if (op.op === "set") setPath(value, op.path, op.value);
        else unsetPath(value, op.path);
      }
      await this.setting.replace(settingsNamespaceOf(ns), value);
      this.syncRevision(ns);
      return this.viewOf(ns, value);
    }
  }

  /** 打开本地文档：只回 `{ opened: true }`，不暴露宿主路径。 */
  override async openSettingsDocument(): Promise<{ opened: true }> {
    return { opened: true };
  }

  /**
   * 深合并一个命名空间（上游 `settings/update` 语义：`patch` 逐键递归，其余类型后写覆盖）。
   * @param input - 命名空间、要合并进去的键树、期望 revision（`undefined` 表示不校验）。
   * @returns 写后的视图。
   */
  override async update(
    ns: string,
    patch: Record<string, unknown>,
    expectedRevision?: number,
  ): Promise<NamespaceView> {
    await this.setting.update(settingsNamespaceOf(ns), patch, expectedRevision);
    this.syncRevision(ns);
    return this.viewOf(ns, this.setting.snapshot()[ns]);
  }

  /**
   * 整段覆盖一个命名空间（上游 `settings/replace` 语义：`section` 就是新值，不与旧值合并）。
   * @param input - 命名空间、新值、期望 revision（`undefined` 表示不校验）。
   * @returns 写后的视图。
   */
  override async replace(
    ns: string,
    section: Record<string, unknown>,
    expectedRevision?: number,
  ): Promise<NamespaceView> {
    await this.setting.replace(settingsNamespaceOf(ns), section, expectedRevision);
    this.syncRevision(ns);
    return this.viewOf(ns, this.setting.snapshot()[ns]);
  }

  /**
   * 把服务面的 revision 同步到本端点的表里。
   *
   * 写的返回值没有了（服务面与上游同签名，`update` / `replace` 回 `void`），所以写后从 `describe` 读一次：
   * revision 的 home 只有一个（`SettingDefault` 的写入计数），端点不自己数。
   * @param ns - 命名空间。
   */
  private syncRevision(ns: string): void {
    const described = this.setting.describe({ redactSecrets: true }).find((item) => item.ns === ns);
    if (described !== undefined) this.revisions.set(ns, described.revision);
  }

  /**
   * 一个命名空间的视图：`value` 是生效值，`base` 只有装配层，`user` 只有用户写过的层。
   *
   * `value` **必须**合并 schema 默认值：客户端 `ui-theme` 的 `ThemeRuntime.adopt` 直接把它当完整配置读
   * （`normalizeFontFamily(value.textFontFamily.split(','))`），缺字段就是浏览器里的
   * `Cannot read properties of undefined (reading 'split')`——写通了、读塌了、刷新回到默认值。
   *
   * `value` 还要合并**装配层**（行 config）：模型页按 `value` 的 `settingsPath` 判「这个 provider 配没配」，
   * 少了 base，装配里 `configure` 配好的 provider 在页面上永远是「未配置」、只能从「添加」里重配一份。
   * @param ns - 命名空间。
   * @param user - 用户层（文档里的原值；没写过就是 `undefined`）。
   * @returns UI 读的视图。
   */
  private viewOf(ns: string, user?: unknown): NamespaceView {
    const userLayer = isSettingDocument(user) ? user : undefined;
    const schema = this.schemas.liveOf(ns);
    const base = this.schemas.baseOf(ns);
    // 计算时按「空层」（`base ?? {}`）；视图层按「有没有装配层」分派（见下）。两个语义分开处理。
    const value = effectiveValueOf(this.schemas.defaultsOf(ns), base ?? {}, userLayer);
    const redacted = redactOf(schema, value);
    return {
      autoGenerate: false,
      ns,
      schema: jsonValueOf(this.schemas.get(ns) ?? { type: "object", dict: {} }),
      value: redacted.value,
      ...(base === undefined ? {} : { base: redactOf(schema, base).value }),
      ...(userLayer === undefined ? {} : { user: redactOf(schema, userLayer).value }),
      applies: "live",
      // 上游字段是可变数组：拷一份（我们内部按 readonly 传，别把可变引用漏出去）。
      secrets: [...redacted.secrets],
      revision: this.revisions.get(ns) ?? 0,
    };
  }
}

/**
 * 抹掉密钥，并把值收成 wire 要的可序列化形状。
 *
 * 算法在 `../setting-view.ts`（服务面 `Setting.describe` 用的是同一份）；这里只多一步收口：
 * 视图字段要求可序列化值（`JsonValue`），而抹密钥不改变可序列化性。
 * @param schema - 该命名空间的活 schema。
 * @param value - 要抹的值。
 * @returns 抹掉密钥的值与密钥位清单。
 */
function redactOf(
  schema: ConfigSchema | undefined,
  value: unknown,
): { value: JsonValue; secrets: readonly RedactedSecret[] } {
  const redacted = redactSettingValue(schema, value);
  return {
    value: jsonValueOf(redacted.value),
    // 契约给的 `path` 是只读的，上游视图要可变数组；在边界拷一份，别把内部引用漏出去。
    secrets: redacted.secrets.map((secret) => ({ path: [...secret.path], set: secret.set })),
  };
}

/**
 * wire 视图字段要的**可序列化值**：判据就是"JSON 能表示"。
 *
 * 设置文档是 TOML 落盘的，本来就只含这些；判不过说明上游塞了别的东西（函数 / `undefined` / 类实例），
 * 在视图边界当场报，比让 wire 序列化时静默改成别的形状清楚。
 * @param value - 待判的值。
 * @returns 同一个值，按 `JsonValue` 看。
 * @throws TypeError 不是可序列化值时抛。
 */
function jsonValueOf(value: unknown): JsonValue {
  if (isJsonValue(value)) return value;
  throw new TypeError(`[setting] 视图字段不是可序列化的 JSON 值（拿到 ${typeof value}）`);
}

/**
 * 这个值能不能用 JSON 表示（递归判据；非有限数字不算）。
 * @param value - 待判的值。
 * @returns 能表示为 `true`。
 */
function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (!isSettingDocument(value)) return false;
  return Object.values(value).every(isJsonValue);
}