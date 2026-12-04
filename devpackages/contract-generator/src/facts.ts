// **契约生成器**：把上游 `Context` 声明投影成本仓的 `contract` / `endpoint` 两面。
//
// 与 `@local/typert-generator` 的区别（这是它独立成包的理由）：
//   - `typert-generator` 产出**上游的**产物（`lib/typert.*.ts`），写到 `vendor/**`；
//   - 本包产出**我们的契约**（`src/{contract,endpoint}/*.ts`），写到 `packages/**`。
// 写区、产物、消费者三样全不同。
//
// 输入三样：
//   1. `vendor/deepseek-harness/package-exports.json`（生成物：contextServices / hasRemoteFace / brand）；
//   2. `./domains.ts`（分域映射，**不用 `peerDependencies`**——它承载依赖不承载归属）；
//   3. 上游源码（`oxc-parser` 读）：能拿到真实类型。
//
// 为什么从源码而不是从 typert 产物：产物里的 `typeSymbol` 对内联类型只有 `#terminal/attach:result`
// 这种字符串（拿不到形状），而源码的 `returnType` 是真类型，`AbortSignal` 与泛型也就自然对了。
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { DOMAINS, type DomainEntry, UNOWNED, upstreamsOf } from "./domains.ts";
import type { ContextDeclaration } from "./project.ts";
import { fieldRecord, fieldStrings, fieldText, fieldValue, isRecord } from "./shape.ts";

/** 一处上游 `Context` 服务（服务名 → 类型名）。 */
export interface ContextService {
  /** `@Injectable({ name })` 的键。 */
  readonly key: string;
  /** 那个键的类型名（`contract` 的投影基准）。 */
  readonly typeName: string;
  /** 哪一侧：`host` 用 `@Injectable({ name })`，`client` 用 `@Injectable()`。 */
  readonly side: "host" | "client";
  /**
   * 类型来自 `import("<路径>").<类型名>` 时，那个路径（**相对声明所在文件**）。
   *
   * 上游有 5 个 `Context` 成员是这种形态（`inputTriggers: import('./contract.ts').InputTriggerServiceContract`）。
   * 不记它就只能拿到字符串 `"import"`，契约会是空令牌。
   */
  readonly importPath?: string;
  /** 声明所在文件的绝对路径（`importPath` 相对它，不是相对包根）。 */
  readonly declaredIn?: string;
  /**
   * 类型是 `typeof <值>` —— 用 **`InjectionToken`** 生成值令牌，不是 `abstract class`。
   *
   * 上游 `ctx.provide("dshHomePath", dshHomePath)` 就是这种：**没有实现类，由上游在 mount 期
   * 按名字发布**——正是 `token.ts` 里 `InjectionToken` 那一档的形态。
   */
  readonly valueType?: boolean;
}

/** 一个上游包在生成器眼里的事实。 */
export interface UpstreamFacts {
  readonly name: string;
  /** 上游包目录（相对上游根）；不在 workspace 时 `null`。 */
  readonly dir: string | null;
  readonly hasRemoteFace: boolean;
  readonly contextServices: readonly ContextService[];
  /** `src/brand.ts` 里的品牌类型名（从那个文件 re-export）。 */
  readonly brandModulePath: string | null;
  /** 包根里的铸造器名（`export function XxxId`）。 */
  readonly brandCastFunctions: readonly string[];
}

/** `package-exports.json` 的形状（只声明用到的字段）。 */
interface ManifestEntry {
  readonly dir?: unknown;
  readonly hasRemoteFace?: unknown;
  readonly contextServices?: unknown;
  readonly brandModulePath?: unknown;
  readonly brandCastFunctions?: unknown;
  /**
   * 包根导出的形态（清单预计算）：`contract` / `mixed` / `impl` / `plugin` / `values`。
   *
   * 判据用它决定「这个上游包该不该有 owner」：`contract` / `mixed` 有契约面，
   * `impl` / `plugin` / `values` 没有。
   */
  readonly shape?: unknown;
}

/**
 * 读一个上游包在清单里的事实。
 * @param manifest - `package-exports.json` 解析后的 `packages` 表。
 * @param name - 上游包名。
 * @returns 事实；清单里没有时 `undefined`。
 */
function factsOf(
  manifest: Readonly<Record<string, ManifestEntry>>,
  name: string,
): UpstreamFacts | undefined {
  const entry = manifest[name];
  if (entry === undefined) return undefined;
  const services: ContextService[] = [];
  for (const side of ["host", "client"] as const) {
    for (const [key, typeName] of Object.entries(
      fieldRecord(entry, "contextServices", side) ?? {},
    )) {
      if (typeof typeName === "string") services.push({ key, typeName, side });
    }
  }
  // **清单只存 `{键: 类型名}`**（它是生成物，从「首个标识符」推的）。两类需要更细的信息，
  // 只能回到上游源码再读一遍 `Context` 声明（见 `refineContextServices`）：
  //   - `import("./contract.ts").X` 型：清单里记成 `"import"`，要拿到真实路径与类型名；
  //   - `typeof <值>` 型：清单里记成 `"unknown"` 之类，要知道它**不是服务面**（不生成契约）。
  return {
    name,
    dir: fieldText(entry, "dir") ?? null,
    hasRemoteFace: fieldValue(entry, "hasRemoteFace") === true,
    contextServices: services.sort((l, r) => l.key.localeCompare(r.key)),
    brandModulePath: fieldText(entry, "brandModulePath") ?? null,
    brandCastFunctions: fieldStrings(entry, "brandCastFunctions") ?? [],
  };
}

/**
 * 读上游包清单的 `packages` 表。
 * @param repoRoot - 仓库根。
 * @returns 包名 → 条目。
 */
export async function readManifest(
  repoRoot: string,
): Promise<Readonly<Record<string, ManifestEntry>>> {
  const path = join(repoRoot, "vendor", "deepseek-harness", "package-exports.json");
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  const entry = fieldRecord(parsed);
  if (entry === undefined) throw new Error(path + ": 顶层不是对象");
  const packages = fieldRecord(entry, "packages");
  if (packages === undefined) throw new Error(path + ": 缺 packages 表");
  const table: Record<string, ManifestEntry> = {};
  for (const [name, value] of Object.entries(packages)) {
    if (isRecord(value)) table[name] = value;
  }
  return table;
}

/** 一条 `Context` 成员的原始声明信息（`refineContextServices` 的输入）。 */
/**
 * 用上游源码补全 `Context` 成员的**细信息**（清单里没有的两类）。
 *
 * 清单只存「键 → 首个标识符」，这对下面两种形态都不够：
 * - `inputTriggers: import("./contract.ts").InputTriggerServiceContract` → 清单记 `"import"`；
 * - `dshHomePath?: typeof dshHomePath` → 清单记成别的，而它**是值不是服务面**。
 * @param declarations - 该上游包 `Context` 的原始声明。
 * @param services - 清单给出的服务列表。
 * @returns 补全后的服务列表（`import` 型拿到真实路径与类型名，`typeof` 型被标记）。
 */
export function refineContextServices(
  declarations: readonly ContextDeclaration[],
  services: readonly ContextService[],
): ContextService[] {
  return services.map((service) => {
    const declaration = declarations.find((item) => item.key === service.key);
    if (declaration?.importPath !== undefined && declaration.importTypeName !== undefined) {
      return {
        ...service,
        typeName: declaration.importTypeName,
        importPath: declaration.importPath,
        // `exactOptionalPropertyTypes`：显式给 `undefined` 与「不给」不同类型，要这样写。
        ...(declaration.declaredIn === undefined ? {} : { declaredIn: declaration.declaredIn }),
      };
    }
    if (declaration?.valueType === true) return { ...service, valueType: true };
    return service;
  });
}
/**
 * 同一 `Context` 键被多个上游包声明时，**谁定义了那个类型就归谁**。
 *
 * 实测只有一组：`client:remote` —— `dsh-api-gateway` 与 `dsh-api-remotes` 都声明
 * `remote: ClientRemote`，而 `ClientRemote` 定义在 gateway。这是「同一服务被两个包重复声明」，
 * **不是分域错**：分域该跟类型定义走，其余是重复声明、忽略。
 *
 * 多包都定义（歧义）时不猜——报冲突给人工裁定。
 * @param manifest - 清单表。
 * @param upstreamRoot - 上游根（读源码判「本包有没有定义这个类型」）。
 * @returns 冲突列表（键 / 各候选包 / 各自定义位置）；无冲突时为空。
 */
export async function findDuplicateKeyConflicts(
  manifest: Readonly<Record<string, ManifestEntry>>,
  upstreamRoot: string,
): Promise<readonly DuplicateKeyConflict[]> {
  const { readdir: readdirOf, readFile: readFileOf } = await import("node:fs/promises");
  const { join: joinPath } = await import("node:path");

  /** 一个包 `src/**` 的全部源码。 */
  const sourcesOf = async (dir: string): Promise<string[]> => {
    const out: string[] = [];
    const walk = async (current: string): Promise<void> => {
      for (const item of await readdirOf(current, { withFileTypes: true }).catch(() => [])) {
        if (["node_modules", "dist", "__tests__", "tests"].includes(item.name)) continue;
        const path = joinPath(current, item.name);
        if (item.isDirectory()) {
          await walk(path);
          continue;
        }
        if (item.name.endsWith(".ts") && !item.name.endsWith(".d.ts")) {
          out.push(await readFileOf(path, "utf8").catch(() => ""));
        }
      }
    };
    await walk(dir);
    return out;
  };

  /**
   * 这个包对某个键的**运行期身份**：提供者 / 消费者。
   *
   * 判据是**运行期行为**，不是 `interface Context` 里有没有那个键——那是**声明合并**，
   * 提供者与消费者都会往里加（提供者声明自己提供，消费者说清自己注入的类型），只看它分不出来。
   * @param sources - 该包的源码。
   * @param key - `Context` 的键。
   * @returns `provider` / `consumer` / `both` / `neither`。
   */
  const identityOf = (sources: readonly string[], key: string): "provider" | "consumer" | "both" | "neither" => {
    let provides = false;
    let consumes = false;
    for (const text of sources) {
      // `super(ctx, "remote")` / `ctx.provide("remote", …)` → 提供者。
      for (const match of text.matchAll(/super\(\s*(?:ctx|this\.ctx)?\s*,?\s*["\x27]([^"\x27]+)["\x27]/gu)) {
        if (match[1] === key) provides = true;
      }
      for (const match of text.matchAll(/\.provide\(\s*["\x27]([^"\x27]+)["\x27]/gu)) {
        if (match[1] === key) provides = true;
      }
      // `export const inject = [...]` / `static inject = [...]` → 消费者。
      for (const match of text.matchAll(/(?:export const|static) inject\s*=\s*\[([^\]]*)\]/gu)) {
        for (const item of (match[1] ?? "").matchAll(/["\x27]([^"\x27]+)["\x27]/gu)) {
          if (item[1] === key) consumes = true;
        }
      }
    }
    if (provides && consumes) return "both";
    if (provides) return "provider";
    if (consumes) return "consumer";
    return "neither";
  };

  // 收集「哪些包声明了哪个键」（`interface Context` 只用来取键 → 类型名，不判归属）。
  const byKey = new Map<string, { pkg: string; typeName: string; dir: string }[]>();
  for (const [pkg, entry] of Object.entries(manifest)) {
    if (typeof entry.dir !== "string") continue;
    for (const side of ["host", "client"] as const) {
      for (const [key, typeName] of Object.entries(
        fieldRecord(entry, "contextServices", side) ?? {},
      )) {
        if (typeof typeName !== "string") continue;
        const id = `${side}:${key}`;
        const list = byKey.get(id) ?? [];
        list.push({ pkg, typeName, dir: entry.dir });
        byKey.set(id, list);
      }
    }
  }

  const conflicts: DuplicateKeyConflict[] = [];
  for (const [id, entries] of byKey) {
    if (entries.length < 2) continue;
    const key = id.split(":")[1] ?? "";
    const providers: string[] = [];
    const consumers: string[] = [];
    const both: string[] = [];
    for (const entry of entries) {
      const identity = identityOf(await sourcesOf(joinPath(upstreamRoot, entry.dir, "src")), key);
      if (identity === "provider") providers.push(entry.pkg);
      else if (identity === "consumer") consumers.push(entry.pkg);
      else if (identity === "both") both.push(entry.pkg);
    }
    // 恰好一个提供者 → 归它；其余是消费者（它们声明那个键只是为了说清注入类型）。
    if (providers.length === 1 && both.length === 0) continue;
    // 其余情况都是歧义：零个提供者、多个提供者、或某包两者兼有。
    conflicts.push({
      id,
      candidates: entries.map((entry) => `${entry.pkg}#${entry.typeName}`),
      providers,
      consumers,
      both,
    });
  }
  return conflicts;
}
/** 同一 `Context` 键的归属冲突。 */
export interface DuplicateKeyConflict {
  /** `side:key`（`client:remote`）。 */
  readonly id: string;
  /** 各声明方（`包#类型名`）。 */
  readonly candidates: readonly string[];
  /** 运行期**提供者**（`super(ctx, 键)` / `provide(键, …)`）。 */
  readonly providers: readonly string[];
  /** 运行期**消费者**（`inject` 里含该键）。 */
  readonly consumers: readonly string[];
  /** 既提供又消费（歧义）。 */
  readonly both: readonly string[];
}
/** 一条映射校验问题。 */
export interface DomainProblem {
  readonly upstream: string;
  readonly reason: string;
}

/**
 * 校验分域映射（生成前跑，`problems` 非空即终止）。
 *
 * 两类问题：
 * ① 映射里的上游包不在清单里（拼错 / 上游改了名）；
 * ② 它的 `contextServices` 与 `hasRemoteFace` 都空（这条映射多余，生成不出任何东西）。
 * @param manifest - 清单表。
 * @param domains - 分域映射。
 * @returns 问题列表。
 */
/**
 * 这个本仓包是不是住在 `packages/agent-ex/` 下。
 *
 * 判据是**目录层**，不是包名：`owner` 只给包名（`@morlay/session-rdb`），要看它落在哪一层得查盘。
 * @param upstreamRoot - 上游根（用来回溯到仓库根）。
 * @param owner - 本仓包名（`@morlay/<目录名>`）。
 * @returns 在 `packages/agent-ex/` 下则为 true。
 */
async function isAgentExPackage(upstreamRoot: string, owner: string): Promise<boolean> {
  const dir = owner.replace("@morlay/", "");
  const { access } = await import("node:fs/promises");
  const repoRoot = join(upstreamRoot, "..", "..");
  const exists = await access(join(repoRoot, "packages", "agent-ex", dir, "package.json")).then(
    () => true,
    () => false,
  );
  return exists;
}
/**
 * 这个上游包里有没有 `interface Events` 声明。
 *
 * 读源码判（清单里没有这个字段）：**事件面是「第三种面」**，与 contract / endpoint 平级。
 * 只看前两种会把「只有事件面」的包当成映射多余（`dsh-tool-registry-ptc` 就是这种）。
 * @param upstreamRoot - 上游根（绝对路径）。
 * @param entry - 清单条目（用它的 `dir`）。
 * @returns 有则为 true。
 */
async function hasEvents(upstreamRoot: string, entry: ManifestEntry): Promise<boolean> {
  if (typeof entry.dir !== "string") return false;
  // 只在 `src/**` 里找；用文本扫描足够（我们只需要「有没有」，不值得为它解析整棵树）。
  const walk = async (dir: string): Promise<boolean> => {
    for (const item of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (["node_modules", "dist", "__tests__", "tests"].includes(item.name)) continue;
      const path = join(dir, item.name);
      if (item.isDirectory()) {
        if (await walk(path)) return true;
        continue;
      }
      if (!item.name.endsWith(".ts") || item.name.endsWith(".d.ts")) continue;
      const text = await readFile(path, "utf8").catch(() => "");
      if (text.includes("interface Events")) return true;
    }
    return false;
  };
  return walk(join(upstreamRoot, entry.dir, "src"));
}

export async function validateDomains(
  manifest: Readonly<Record<string, ManifestEntry>>,
  upstreamRoot: string,
  domains: readonly DomainEntry[] = DOMAINS,
): Promise<DomainProblem[]> {
  const problems: DomainProblem[] = [];
  const seen = new Set<string>();
  const missing: string[] = [];
  for (const entry of domains) {
    const name = entry.upstream;
    // 同一个上游包映射两次：归属有歧义，必须由人来定（生成器不猜）。
    if (seen.has(name)) {
      problems.push({ upstream: name, reason: "在映射里出现了两次（归属有歧义）" });
      continue;
    }
    seen.add(name);
    // **`agent-ex` 不许当 owner**。
    //
    // 分层原则：`packages/agent` 是「上游 harness 的依赖本体」（承载上游面），
    // `packages/agent-ex` 是「同一令牌的第二实现与追加行」——**它是自研扩展，更上层，
    // 不可能直接承载上游面**：它只能靠 `agent` 层暴露的契约。
    //
    // 这条防的是「将来有人图省事，把某个上游面包分给 agent-ex」——那会绕开 `agent` 层的契约，
    // 直接绑到上游实现上。
    if (await isAgentExPackage(upstreamRoot, entry.owner)) {
      problems.push({
        upstream: name,
        reason:
          `owner ${entry.owner} 在 packages/agent-ex/ 下——**agent-ex 是自研扩展、不承载上游面**：` +
          "它只能通过 packages/agent 暴露的契约使用上游能力，不能直接分到某个上游包。" +
          "改 owner 到 packages/agent 下的承载包，或把它移出 DOMAINS。",
      });
      continue;
    }
    const facts = factsOf(manifest, name);
    if (facts === undefined) {
      problems.push({ upstream: name, reason: "不在 package-exports.json 里（拼错了或上游改名了）" });
      continue;
    }
    // **`wrap` 必须配 `wrappedFields`**：字段名是人的命名决定，缺省推出来的（类型名 camelCase）
    // 多半不是想要的（`ClientTerminals` 应该叫 `terminals`）。缺了就是配置没写完。
    for (const [key, shape] of Object.entries(entry.contractShapes ?? {})) {
      if (shape !== "wrap") continue;
      if (entry.wrappedFields?.[key] !== undefined) continue;
      problems.push({
        upstream: name,
        reason: `${key} 声明了 wrap 但没给 wrappedFields.${key}（包装字段名是人的命名决定，不猜）`,
      });
    }
    // **三种面任有一即可**：contract（`contextServices`）/ endpoint（`hasRemoteFace`）/ events。
    // 只看前两种会把「只有事件面」的包当成映射多余（`dsh-tool-registry-ptc` 就是：无契约无 remote，
    // 但有 `interface Events`）。
    if (
      facts.contextServices.length === 0 &&
      !facts.hasRemoteFace &&
      !(await hasEvents(upstreamRoot, manifest[name] ?? {}))
    ) {
      problems.push({
        upstream: name,
        reason:
          "三个面都空（contextServices / hasRemoteFace / interface Events 都没有，映射多余）",
      });
    }
  }
  // **反向校验**：有契约面的上游包**必须有 owner**。
  //
  // 口径：`shape ∈ {contract, mixed}` 且 `contextServices` 非空 → 有契约面要承载。
  // 判据只对这两类要求 owner；`impl` / `plugin` / `values` 没有契约面，自然不参与分域。
  // 这条挡住的是「将来真漏了一个契约包」——那会让消费方拿到 `undefined`。
  for (const [name, entry] of Object.entries(manifest)) {
    if (seen.has(name)) continue;
    // **明确不做的**不要求 owner——但理由必须写在 `UNOWNED` 里（判据要能区分「漏了」与「不做」）。
    if (name in UNOWNED) continue;
    const shape = typeof entry.shape === "string" ? entry.shape : undefined;
    if (shape !== "contract" && shape !== "mixed") continue;
    const facts = factsOf(manifest, name);
    if (facts === undefined || facts.contextServices.length === 0) continue;
    missing.push(name);
  }
  if (missing.length > 0) {
    problems.push({
      upstream: missing.sort().join(", "),
      reason: "有契约面（shape ∈ {contract, mixed} 且 contextServices 非空）但**没有 owner**——补 DOMAINS",
    });
  }
  return problems;
}

/**
 * 一个本仓包承载的全部上游包（按名字排序，供稳定输出）。
 * @param owner - 本仓包名（`@morlay/dsh-shell`）。
 * @param manifest - 清单表。
 * @returns 上游包事实列表。
 */
export function factsForDomain(
  owner: string,
  manifest: Readonly<Record<string, ManifestEntry>>,
): UpstreamFacts[] {
  const found: UpstreamFacts[] = [];
  for (const entry of upstreamsOf(owner)) {
    const facts = factsOf(manifest, entry.upstream);
    // **不静默跳过**：清单里没有这个包时，`validateDomains` 已经报过错了；这里再跳过会让
    // 「映射写了、产物没生成」变成一个看不出来的空洞。两者分工：校验负责报错，这里负责不生成。
    if (facts !== undefined) found.push(facts);
  }
  return found;
}