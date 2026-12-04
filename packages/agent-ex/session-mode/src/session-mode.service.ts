// 会话模式的默认实现：模式清单（config 的纯数据 + `<AppEnv.dataDir>/modes/*.toml` 覆盖）、按会话的选择、
// 把一份模式定义落到该会话上（persona + 收口 + 默认模型兜底）。
import type { Agent, LlmCallConfig } from "@morlay/dsh-agent/contract";
import { modelSelectionProjectionDefinition } from "@morlay/dsh-agent";
import { StorageDomain } from "@morlay/dsh-storage/contract";
import type { Session } from "@morlay/dsh-session";
import type { ProjectionHandle } from "@morlay/dsh-session/contract";
import { AgentDirectory } from "@morlay/dsh-agent";
import { SessionProjectionStore, SessionStore } from "@morlay/dsh-session";
import { SessionId } from "@morlay/dsh-session/endpoint";
import { AppEnv } from "@morlay/zephyr-app";
import { inject, Injectable, Logger, type Context, type OnInit } from "@morlay/zephyr";
import { SessionMode } from "@morlay/session-mode/contract";
import { SessionScope } from "@morlay/session-mode/contract";
import type { ModeConfig } from "@morlay/session-mode/contract";
import {
  POLICY_DESCRIPTIONS,
  POLICY_NAMES,
  type PolicyName,
  type SessionModeActiveState,
  type SessionModeDirectory,
  type SessionModeDirectoryEntry,
  type SessionModePatch,
  type SessionModeRoster,
  type SessionModeRow,
  type SessionModeTriState,
} from "@morlay/session-mode/contract";
import {
  FsDeleteIntentEvent,
  FsEditIntentEvent,
  FsWriteIntentEvent,
} from "@morlay/dsh-fs/contract";
import { AgentCreated } from "./events.ts";
import { deniedByList, toolGroupLabel, toolGroupOf } from "./guidance/tool-groups.ts";

import { DEFAULT_MODE, MODE_SOURCES, NOOP_MODE_ID } from "./mode-sources.ts";
import { configProblem, normalizeMode, policyInForce, type ModeInput } from "./modes.ts";
import { installPersona } from "./persona.ts";
import { loadModeOverrides, removeMode, writeMode } from "./mode-store.ts";
import {
  SessionModeOverrides,
  isModeField,
  type SessionModeOverride,
} from "./session-mode-store.ts";
import {
  agentPresetProjection,
  appendSelected,
  sessionModeEditableProjection,
  sessionModeProjection,
} from "./session-mode.projection.ts";
import { unitRegistryOf } from "./session-projection-port.ts";

// 装配输入：`default` 与 `modes` 就是这条行的 config。
// `models` 是退役的顶层形状，留着只为装配期报错（见 `configProblem`）。
export interface SessionModeProviderConfig {
  readonly default?: string;
  readonly modes?: Readonly<Record<string, ModeInput>>;
  readonly models?: Readonly<Record<string, unknown>>;
  // 本部署唯一的 agent preset id：不再向官方 roster 询问（本部署只装它那一份行清单）。
  readonly preset?: string;
}

// 本部署唯一的 agent preset id 的缺省值。
export const DEFAULT_PRESET = "ptc";

function configWithDefaults(input: SessionModeProviderConfig): Required<SessionModeProviderConfig> {
  const configured = input.modes ?? {};
  const models = input.models ?? {};
  const preset = input.preset ?? DEFAULT_PRESET;
  if (Object.keys(configured).length === 0) {
    return {
      default: input.default ?? DEFAULT_MODE,
      modes: Object.fromEntries(MODE_SOURCES.map((source) => [source.id, source])),
      models,
      preset,
    };
  }
  return { default: input.default ?? DEFAULT_MODE, modes: configured, models, preset };
}

// 一个 agent 当前装着的那一份：模式变了就换一份，`dispose` 收干净它名下的注册。
interface Installed {
  dispose(): void;
}

@Injectable()
export class SessionModeDefault extends SessionMode implements OnInit {
  static Config = configWithDefaults;

  private readonly agents = inject(AgentDirectory);

  private readonly sessions = inject(SessionStore);

  private readonly registrations = inject(SessionProjectionStore);

  private readonly scope = inject(SessionScope);

  //
  // 用户模式的落盘根：`AppEnv` 是**唯一**来源（部署值由装配面给，包内不读进程环境）。
  // **必需注入**而不是 optional：`modes/*.toml` 是用户数据，headless 下静默丢比装配期报错难查得多。
  private readonly appEnv = inject(AppEnv);

  // 装配时的配置快照：改这两项靠重挂，已运行会话不自动换定义。
  private readonly config: Required<SessionModeProviderConfig>;

  private readonly definitions = new Map<string, ModeConfig>();

  private readonly installs = new WeakMap<Agent, Installed>();

  // 会话级覆盖：**字段级**的一份（缺的字段跟模式默认），键是会话而不是 agent——它是会话的事实，
  // 恢复会话要能读回来，所以生命周期不跟着 agent 走。
  private readonly overrides = new Map<SessionId, SessionModeOverride>();

  // 已经读过存储的会话（hydrate 一次，之后的读面只读内存）。
  private readonly hydrated = new Set<SessionId>();

  // 进行中的 hydrate：同一次打开面板可能并发问两次，读盘只该发生一次。
  private readonly hydrating = new Map<SessionId, Promise<void>>();

  // 存储域是**可选**的：headless 测试装配与没装存储的部署照样起得来（那就不持久化）。
  private readonly storageDomain = inject.optional(StorageDomain);

  private readonly logger = inject.optional(Logger);

  // 会话一建立就装上：早于它的第一次装配，persona 因此一定在装配之前注册好。
  private readonly created$ = new AgentCreated();

  // 三条意图瀑布（写 / 改 / 删）：令牌在 `@morlay/dsh-fs/contract`，与上游派发同名同形。
  private readonly writeIntent$ = new FsWriteIntentEvent();

  private readonly editIntent$ = new FsEditIntentEvent();

  private readonly deleteIntent$ = new FsDeleteIntentEvent();

  private store: SessionModeOverrides | undefined;

  private stateHandle: ProjectionHandle<string | null> | undefined;

  private editableHandle: ProjectionHandle<boolean> | undefined;

  private pendingModel: ProjectionHandle<{ readonly pending: unknown }> | undefined;

  // 官方 roster 的会话事实（`agentPreset`）：借它的定义读「这个会话挂着哪份 preset」。
  private presetHandle: ProjectionHandle<string | null> | undefined;

  // 构造只收 config（`onInit` 才给 ctx）：装配器按 `Config` 规范化之后只传这一个参数。
  constructor(config: SessionModeProviderConfig = {}) {
    super();
    this.config = configWithDefaults(config);
    const problem = configProblem({
      default: this.config.default,
      modes: this.config.modes,
      models: this.config.models,
    });
    if (problem !== undefined) throw new Error(problem);
    for (const [id, mode] of Object.entries(this.config.modes)) {
      this.definitions.set(id, normalizeMode(mode));
    }
  }

  get defaultId(): string {
    return this.config.default;
  }

  /**
   * 数据根（`AppEnv.dataDir`）：用户模式落在它下面的 `modes/`。
   *
   * `modes/` 那一段由 `mode-store` 拼（`modesDir(root)`）：这一层只给根，**不再自己拼一次**——
   * 两处都拼 `modes` 就落成 `<dataDir>/modes/modes`，写面读面各看一棵树。
   * 方法而不是字段：这一行读的是**注入之后**的 `AppEnv`，字段初始化期它还是占位。
   * @returns 数据根目录。
   */
  private dataRoot(): string {
    return this.appEnv.values.dataDir;
  }

  async onInit(ctx: Context): Promise<void> {
    const domain = this.storageDomain;
    if (domain !== undefined) {
      const store = new SessionModeOverrides(domain, (message) => this.logger?.warn(message));
      this.store = store;
      // 句柄归这一行：卸载时自己关（存储域行的 `closeAll` 是另一条路，别指望它排在我们后面）。
      ctx.effect(() => () => store.close());
    }
    // 用户自己的模式定义覆盖同 id 的模板（`noop` 是保留关键字，不能被覆盖）。
    for (const [id, value] of Object.entries(await loadModeOverrides(this.dataRoot()))) {
      if (id === "noop") continue;
      const base = this.config.modes[id] ?? {};
      this.definitions.set(id, normalizeMode({ ...base, ...value }));
    }
    // 两份都用 `wire` 注册：客户端按投影读会话事实（`projectionValues.sessionMode`）。
    // 注册走 `unitRegistryOf` 那个窄面（键是自有的、上不了上游那张投影表，理由见那个文件）。
    const units = unitRegistryOf(this.registrations);
    this.stateHandle = await units.register(sessionModeProjection);
    this.editableHandle = await units.register(sessionModeEditableProjection);
    // `agentPreset` 归官方 roster：同样只借它的定义读会话事实（registry 没装时 header 里的值照旧可读）。
    this.presetHandle = await units.register(agentPresetProjection(this.config.preset));
    // 上游那份 `modelSelection` 由 agent-loop 注册：这里拿同一个定义再注册一次只是要一个读句柄。
    this.pendingModel = await units.register(modelSelectionProjectionDefinition);

    // 会话一建立就装上（同 `tool-guidance` 的范本：订阅走 `AgentCreated` 令牌，不写事件名字符串）。
    this.created$.on(({ agent }) => {
      this.installFor(agent);
    });
    // 按模式的 policy 拦截：这三条 waterfall 上游 `fs-observation-policy` 独占决策槽，只能 `prepend` 抢在它前面。
    // 三条各一个令牌（`onWaterfall` 比 `on` 多一个 `next`，两者类型位不同，用错在编译期就报）。
    this.writeIntent$.onWaterfall(
      (_target, actor, next) => this.decidePolicy("fs/write-intent", actor, next),
      { prepend: true },
    );
    this.editIntent$.onWaterfall(
      (_target, actor, next) => this.decidePolicy("fs/edit-intent", actor, next),
      { prepend: true },
    );
    this.deleteIntent$.onWaterfall(
      (_target, actor, next) => this.decidePolicy("fs/delete-intent", actor, next),
      { prepend: true },
    );
  }

  list(): SessionModeRow[] {
    return this.idsFor("main").map((id) => {
      const mode = this.definition(id);
      return {
        id,
        name: mode.name,
        ...(mode.description === "" ? {} : { description: mode.description }),
      };
    });
  }

  idsFor(role: "main" | "subagent"): string[] {
    return [...this.definitions.entries()]
      .filter(([, mode]) => mode.role.includes(role))
      .map(([id]) => id);
  }

  modesFor(role: "main" | "subagent"): { id: string; mode: ModeConfig }[] {
    return this.idsFor(role).map((id) => ({ id, mode: this.definition(id) }));
  }

  roster(): SessionModeRoster {
    return { default: this.defaultId, modes: this.list() };
  }

  definition(id?: string): ModeConfig {
    const wanted = id ?? this.defaultId;
    const mode = this.definitions.get(wanted);
    if (mode === undefined) {
      throw new Error(
        `未知的模式 ${JSON.stringify(wanted)}；可用的是 ${[...this.definitions.keys()].join(", ")}`,
      );
    }
    return mode;
  }

  selectedOf(session: Session): string | null {
    return this.stateHandle?.stateOf(session) ?? null;
  }

  modeOf(session: Session): string {
    return this.selectedOf(session) ?? this.defaultId;
  }

  modeOfSession(session: Session): ModeConfig {
    return this.definition(this.modeOf(session));
  }

  editableOf(session: Session): boolean {
    return this.editableHandle?.stateOf(session) ?? true;
  }

  knownToolsOf(agent: Agent): readonly string[] {
    return this.scope.knownTools(agent);
  }

  modeForPreset(preset: string | undefined): string | undefined {
    if (preset === undefined) return undefined;
    const owners = [...this.definitions.entries()]
      .filter(([, mode]) => mode.presetsOnly.includes(preset))
      .map(([id]) => id);
    return owners.length === 1 ? owners[0] : undefined;
  }

  async select(sessionId: SessionId, mode: string): Promise<string> {
    const definition = this.definition(mode);
    if (!definition.role.includes("main")) {
      throw new Error(`模式 ${JSON.stringify(mode)} 不是用户可选的（它的 role 里没有 main）。`);
    }
    const session = this.sessions.get(sessionId);
    if (session === undefined) throw new Error(`未知的会话 ${sessionId}`);
    if (!this.editableOf(session)) {
      throw new Error("这个会话已经开始，模式不能再改；要换模式请新开一个会话。");
    }
    // 不换 preset：本部署只装 config.preset 那一份行清单，会话建好就已经是它。
    const agent = this.agents.get(sessionId);
    if (this.selectedOf(session) !== mode) appendSelected(session, mode);
    if (agent !== undefined) this.installFor(agent, mode);
    return mode;
  }

  applyTo(agent: Agent, mode: string, options: { record?: boolean } = {}): void {
    this.definition(mode);
    if (options.record !== false) appendSelected(agent.session, mode);
    this.installFor(agent, mode);
  }

  async activeState(sessionId: SessionId): Promise<SessionModeActiveState | undefined> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return undefined;
    // 面板的读面就是 hydrate 的触发点：不是每个会话都会打开面板，恢复到没人看的会话不该白读一次盘。
    await this.hydrate(sessionId);
    const agent = this.agents.get(sessionId);
    const id = this.modeOf(session);
    const base = this.definition(id);
    const override = this.overrides.get(sessionId);
    const effective = this.effectiveOf(agent, id);
    return {
      mode: { id, name: base.name, description: base.description },
      // `config` 是**当下生效**的那一份（模式默认 + 会话覆盖）；`session` 只记覆盖了哪些字段。
      config: effective,
      session: override === undefined ? undefined : structuredClone(override),
      overriddenFields: override === undefined ? [] : changedFieldsOf(override, base),
      catalog: await this.buildCatalog(agent, base, effective),
      editable: this.editableOf(session),
      // 保留 id（`noop`）与部署默认都不可删：前者删了要重启才恢复，后者删了这条行就没有默认可落。
      deletable: id !== this.defaultId && id !== NOOP_MODE_ID && this.definitions.size > 1,
    };
  }

  async setModePatch(
    sessionId: SessionId,
    patch: SessionModePatch,
  ): Promise<SessionModeActiveState | undefined> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return undefined;
    const agent = this.agents.get(sessionId);
    // 补丁是在**已有覆盖**上改：先把存储里那份读回来，否则一次逐字段回退会顺手抹掉别的字段。
    await this.hydrate(sessionId);
    const next: Record<string, unknown> = { ...this.overrides.get(sessionId) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) Reflect.deleteProperty(next, key);
      else next[key] = value;
    }
    // 清到空就是没有覆盖：删掉整条记录，别留一条空壳。
    await this.persist(sessionId, Object.keys(next).length === 0 ? undefined : next);
    if (agent !== undefined) this.installFor(agent);
    return this.activeState(sessionId);
  }

  async setSwitches(
    sessionId: SessionId,
    patch: Readonly<Partial<Record<"instructions" | "skills" | "runtimeContext", boolean | null>>>,
  ): Promise<SessionModeActiveState | undefined> {
    return this.setModePatch(sessionId, patch);
  }

  async applyConfig(
    sessionId: SessionId,
    config: ModeConfig,
  ): Promise<SessionModeActiveState | undefined> {
    const agent = this.agents.get(sessionId);
    if (agent === undefined) return undefined;
    // **先落存储，成功之后才改内存**：写失败时整次调用失败，会话仍停在旧覆盖上（不留半份）。
    // 反过来（先改内存再写盘、失败回滚）要记住旧值并在失败路径上复原，多一条只在出错时才跑的路径。
    await this.persist(sessionId, structuredClone(config));
    this.installFor(agent);
    return this.activeState(sessionId);
  }

  async saveConfig(
    sessionId: SessionId,
    config: ModeConfig,
  ): Promise<SessionModeActiveState | undefined> {
    const agent = this.agents.get(sessionId);
    if (agent === undefined) return undefined;
    const modeId = this.modeOf(agent.session);
    const next = normalizeMode(config);
    this.definitions.set(modeId, next);
    await writeMode(this.dataRoot(), modeId, plainMode(next));
    // 覆盖已经等于新的默认了：整条记录与内存那份一起删。
    await this.persist(sessionId, undefined);
    this.installFor(agent, modeId);
    return this.activeState(sessionId);
  }

  async saveAsDefault(sessionId: SessionId): Promise<SessionModeActiveState | undefined> {
    const agent = this.agents.get(sessionId);
    if (agent === undefined) return undefined;
    await this.hydrate(sessionId);
    if (this.overrides.get(sessionId) === undefined) return this.activeState(sessionId);
    const modeId = this.modeOf(agent.session);
    // 写回的是**当前生效配置**（模式定义 + 会话覆盖），不是覆盖那几项：写盘的定义要是完整的一份。
    const effective = this.effectiveOf(agent, modeId);
    this.definitions.set(modeId, structuredClone(effective));
    await writeMode(this.dataRoot(), modeId, plainMode(effective));
    // 覆盖保留：写回默认不该把当前会话立刻退回旧默认（它刚被写进定义，生效态本来就不变）。
    this.installFor(agent, modeId);
    return this.activeState(sessionId);
  }

  async saveAsNewMode(sessionId: SessionId, code: string, name?: string): Promise<string> {
    const agent = this.agents.get(sessionId);
    if (agent === undefined) throw new Error("会话不存在。");
    const id = code.trim();
    if (id.length === 0) throw new Error("模式 code 不能为空。");
    if (!/^[a-zA-Z0-9_-]+$/u.test(id))
      throw new Error("模式 code 只能包含字母、数字、下划线与连字符。");
    if (this.definitions.has(id)) throw new Error(`模式 ${id} 已存在。`);
    const merged = this.effectiveOf(agent, this.modeOf(agent.session));
    // 名字留空就用 code（`trim()` 之后空串与「没给」同一口径）。
    const trimmed = name?.trim();
    const next = normalizeMode({
      ...merged,
      name: trimmed !== undefined && trimmed !== "" ? trimmed : id,
    });
    this.definitions.set(id, next);
    await writeMode(this.dataRoot(), id, plainMode(next));
    return id;
  }

  async deleteMode(sessionId: SessionId): Promise<string> {
    const agent = this.agents.get(sessionId);
    if (agent === undefined) throw new Error("会话不存在。");
    const modeId = this.modeOf(agent.session);
    if (modeId === this.defaultId) throw new Error("部署默认模式不能删除。");
    const remaining = [...this.definitions.keys()].filter((id) => id !== modeId);
    if (remaining.length === 0) throw new Error("至少要留一个模式。");
    this.definitions.delete(modeId);
    await removeMode(this.dataRoot(), modeId);
    await this.persist(sessionId, undefined);
    if (this.selectedOf(agent.session) === modeId) appendSelected(agent.session, this.defaultId);
    this.installFor(agent, this.defaultId);
    return this.defaultId;
  }

  // 这个会话的覆盖**只读一次盘**：`hydrated` 记已经读过的会话，`hydrating` 兜住并发的两次首次调用。
  private async hydrate(sessionId: SessionId): Promise<void> {
    if (this.hydrated.has(sessionId)) return;
    const store = this.store;
    if (store === undefined) {
      // 没有存储域：这个会话就是没有覆盖，内存里那份（本次进程写进去的）继续有效。
      this.hydrated.add(sessionId);
      return;
    }
    const pending = this.hydrating.get(sessionId);
    if (pending !== undefined) {
      await pending;
      return;
    }
    const reading = (async () => {
      try {
        const record = await store.read(sessionId);
        // 读与写并发时以后写的为准：hydrate 落地前已经写进去的那份不被磁盘上的旧值盖掉。
        if (record !== undefined && !this.overrides.has(sessionId)) {
          this.overrides.set(sessionId, record);
          // 读回来的覆盖要真的生效：会话建立时装的是模式默认那一份，这里补一次重装（重装是幂等的）。
          const agent = this.agents.get(sessionId);
          if (agent !== undefined) this.installFor(agent);
        }
        this.hydrated.add(sessionId);
      } finally {
        this.hydrating.delete(sessionId);
      }
    })();
    this.hydrating.set(sessionId, reading);
    await reading;
  }

  // 一次覆盖的落点：`undefined` = 删掉整条记录，否则整条替换；内存跟着走——**存储先成功**。
  //
  // 两条路都不留半份：写失败时内存保持原样（调用方看到的是整次失败），删失败时同样。
  private async persist(
    sessionId: SessionId,
    record: SessionModeOverride | undefined,
  ): Promise<void> {
    if (record === undefined) {
      await this.store?.remove(sessionId);
      this.overrides.delete(sessionId);
      this.hydrated.add(sessionId);
      return;
    }
    await this.store?.write(sessionId, record);
    this.overrides.set(sessionId, record);
    this.hydrated.add(sessionId);
  }

  // 这个会话**实际生效**的模式定义：模式配置 + 会话覆盖（覆盖是字段级的，缺的字段跟模式默认）。
  private effectiveOf(agent: Agent | undefined, modeId: string): ModeConfig {
    const base = this.definition(modeId);
    const override = agent === undefined ? undefined : this.overrides.get(agent.session.id);
    if (override === undefined) return structuredClone(base);
    // 字段级的覆盖：记录里没有的字段跟模式默认。`defaultModel` 是可省略字段，展开时是"没有"而不是 `undefined`，
    // 所以这里按 `ModeConfig` 收一次口——它只在内部当"完整的一份"用。
    return { ...structuredClone(base), ...override };
  }

  // 装配或换掉该 agent 的那一份（同一模式重复 applyTo 会重装一次，收口本身是幂等的）。
  private installFor(agent: Agent, modeId: string = this.resolveModeId(agent)): void {
    this.installs.get(agent)?.dispose();
    const mode = this.effectiveOf(agent, modeId);
    const account = this.scope.account(agent);
    account.add(installPersona(agent, mode.persona));
    // 默认模型兜底不在这里挂：它由 `ScopedAgentRequest` 这个 per-agent 行订阅在本 agent 的
    // `agent/request` 上（模式在请求时现读，换模式不必重装监听）。
    this.scope.apply(agent, {
      name: mode.name,
      allowTools: mode.allowTools,
      denyTools: mode.denyTools,
      allowSkills: mode.allowSkills,
      denySkills: mode.denySkills,
      instructions: mode.instructions,
      skills: mode.skills,
      runtimeContext: mode.runtimeContext,
      dropSections: mode.dropSections,
    });
    this.installs.set(agent, { dispose: () => account.release() });
  }

  // 该 agent 用哪个模式：会话选过（投影上有）优先，子代理继承父，其余用部署默认。
  //
  // 继承与官方 roster 的映射会写进子会话日志（它是一条会话事实，冷恢复与 fork 靠它重建）；
  // **回落部署默认不写**——没选过的会话 `selectedOf` 就该是 `null`，`modeOf` 在它之上落默认。
  private resolveModeId(agent: Agent): string {
    const selected = this.selectedOf(agent.session);
    if (selected !== null) return selected;
    const mapped = this.modeForPreset(this.presetOf(agent.session));
    if (mapped !== undefined) {
      appendSelected(agent.session, mapped);
      return mapped;
    }
    const inherited = this.inheritedModeId(agent);
    if (inherited === undefined) return this.defaultId;
    appendSelected(agent.session, inherited);
    return inherited;
  }

  // 这个会话挂着哪份 preset：本行自己的最小投影（读 header，缺省是 config 那一个）。
  private presetOf(session: Session): string | undefined {
    const state = this.presetHandle?.stateOf(session);
    return typeof state === "string" ? state : undefined;
  }

  // 子代理（`origin: 'subagent'`）继承父当前模式。
  // 判据不用 `parentSession`：普通 fork 也可能带着它，那样 fork 出来的会话会去继承源的模式。
  private inheritedModeId(agent: Agent): string | undefined {
    const header = agent.session.header;
    if (header.origin !== "subagent") return undefined;
    const parentId = header.parentSession;
    if (parentId === undefined) return undefined;
    const parent = this.agents.get(parentId);
    return parent === undefined ? undefined : this.modeOf(parent.session);
  }

  /**
   * 默认模型兜底：只在会话尚无任何模型事实时接管这一请求的路由（配置事实，不写会话事件）。
   *
   * 挂点由 per-agent 那一行（`ScopedAgentRequest`）提供：订阅装在 agent 的 scope 上，这里只算结果。
   * @param agent - 这是哪个 agent 的请求（模式按会话现读，换模式不需要重装监听）。
   * @param resolved - 上游（其他监听者）给出的配置。
   * @returns 最终配置。
   */
  override applyDefaultModel(agent: Agent, resolved: LlmCallConfig): LlmCallConfig {
    const model = this.effectiveOf(agent, this.resolveModeId(agent)).defaultModel;
    if (model === undefined) return resolved;
    const pending = this.pendingModel?.stateOf(agent.session).pending;
    if (pending !== undefined && pending !== null) return resolved;
    if (agent.session.requestHeader() !== undefined) return resolved;
    const effort = effortOf(model.reasoningEffort);
    return {
      ...resolved,
      provider: model.provider,
      model: model.model,
      ...(effort === undefined ? {} : { reasoningEffort: effort }),
    };
  }

  // 一条 policy 规则在**这次调用**里还生效吗（`true` = 交给上游）。认不出 agent 时一律按"没配"读。
  private policyOf(policy: PolicyName, actor: unknown): boolean {
    const agent = agentOfActor(actor);
    if (agent === undefined) return true;
    const modeId = this.modeOf(agent.session);
    if (!this.definitions.has(modeId)) return true;
    return policyInForce(this.effectiveOf(agent, modeId), policy);
  }

  // 规则生效就原样交给上游；被禁用就先让上游算完再丢掉结论（连它抛出的拒绝一起）。
  private async decidePolicy<T>(
    policy: PolicyName,
    actor: unknown,
    // 瀑布的 `next` 在上游是同步的（`Next<T> = () => T`），也允许实现返回 Promise。
    next: () => T | Promise<T>,
  ): Promise<T | undefined> {
    if (this.policyOf(policy, actor)) return await next();
    try {
      await next();
    } catch {
      // 上游的拒绝是这次裁决的一部分：禁用就是连它一起不要。
    }
    return undefined;
  }

  // 全量目录 + 会话覆盖的三态：面板的折叠组读它。
  private async buildCatalog(
    agent: Agent | undefined,
    base: ModeConfig,
    effective: ModeConfig,
  ): Promise<SessionModeDirectory> {
    const entry = (
      id: string,
      description: string,
      group: string | undefined,
      allowKey: "allowTools" | "allowSkills" | "allowPolicies",
      denyKey: "denyTools" | "denySkills" | "denyPolicies",
    ): SessionModeDirectoryEntry => {
      const fallback: SessionModeTriState | "default" = deniedByList(base[denyKey], id)
        ? "deny"
        : base[allowKey].length > 0
          ? base[allowKey].includes(id)
            ? "allow"
            : "deny"
          : "default";
      const baseDeny = deniedByList(base[denyKey], id);
      const effDeny = deniedByList(effective[denyKey], id);
      const override: SessionModeTriState | null =
        baseDeny !== effDeny
          ? effDeny
            ? "deny"
            : "allow"
          : base[allowKey].includes(id) !== effective[allowKey].includes(id)
            ? effective[allowKey].includes(id)
              ? "allow"
              : "deny"
            : null;
      return {
        id,
        description,
        ...(group === undefined ? {} : { group, groupLabel: toolGroupLabel(group) }),
        fallback,
        override,
      };
    };
    const tools = agent === undefined ? [] : this.scope.catalogOf(agent);
    const skills = agent === undefined ? [] : await this.scope.skillCatalog(agent);
    return {
      tools: tools.map((tool) =>
        entry(tool.name, tool.description, toolGroupOf(tool.name), "allowTools", "denyTools"),
      ),
      skills: skills.map((skill) =>
        entry(skill.name, skill.description, undefined, "allowSkills", "denySkills"),
      ),
      policies: POLICY_NAMES.map((policy) =>
        entry(policy, POLICY_DESCRIPTIONS[policy], undefined, "allowPolicies", "denyPolicies"),
      ),
    };
  }
}

// 覆盖里**与模式默认不同**的那些字段（面板按它标"来自会话"）：键先按字段名单判一次，再逐字段比。
function changedFieldsOf(override: SessionModeOverride, base: ModeConfig): (keyof ModeConfig)[] {
  const changed: (keyof ModeConfig)[] = [];
  for (const [key, value] of Object.entries(override)) {
    if (!isModeField(key)) continue;
    if (JSON.stringify(value) !== JSON.stringify(base[key])) changed.push(key);
  }
  return changed;
}

/**
 * 模式配置里的推理强度 → `LlmCallConfig` 要的那一份。
 *
 * `LlmCallConfig.reasoningEffort` 是上游的品牌类型（`ReasoningEffortId`），值就是同一个字符串；品牌在这里
 * 只意味着"适配器认得的一个名字"。配置里唯一能写错的是空串，校验它，其余交给适配器（认不认由它裁决）。
 * @param value - 模式配置里的推理强度（TOML 上的裸字符串）。
 * @returns 能交给上游的那一份；没写或写空给 `undefined`。
 */
function effortOf(
  value: string | undefined,
): NonNullable<LlmCallConfig["reasoningEffort"]> | undefined {
  return value !== undefined && isReasoningEffort(value) ? value : undefined;
}

function isReasoningEffort(value: string): value is NonNullable<LlmCallConfig["reasoningEffort"]> {
  return value.trim().length > 0;
}

/**
 * 瀑布 actor 上带的那个 agent：上游按 `{ agent }` 派发，本包只认带得动会话的那一个。
 * @param actor - 派发方给的 actor（形状不归我们定，读之前收窄）。
 * @returns 认得出就是它，否则 `undefined`。
 */
function agentOfActor(actor: unknown): Agent | undefined {
  if (typeof actor !== "object" || actor === null || !("agent" in actor)) return undefined;
  return isAgent(actor.agent) ? actor.agent : undefined;
}

function isAgent(value: unknown): value is Agent {
  if (typeof value !== "object" || value === null) return false;
  if (!("session" in value)) return false;
  const session = value.session;
  if (typeof session !== "object" || session === null || !("id" in session)) return false;
  return typeof session.id === "string";
}

// TOML 不能表示 undefined：写盘前把空值字段剔掉。
function plainMode(value: ModeConfig): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}
