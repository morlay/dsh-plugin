// 文件围栏：继承官方 `LocalFileSystem`，在五个写面与 `resolve`（读入口）上叠加本包的规则。
//
// 与官方 `fs-sandbox` 同一威胁模型（受信代码 + 模型可控路径）；内核级隔离仍归 `ctx.sandbox`。
// 规则里的相对路径相对**会话工作区**解析：读写两侧同一个基准，读被拒的文件才不会在写路径上被放行。
/* `FsError` 是**值**（`instanceof` / `new`）：契约面只出类型，值在包根（宿主值面）。 */
import { FsError } from "@morlay/dsh-fs";
import type {
  FsDeleteOutcome,
  FsEditOutcome,
  FsEditRequest,
  FsMoveOutcome,
  FsTarget,
  FsVersion,
  FsWriteIntent,
  FsWriteOutcome,
} from "@morlay/dsh-fs/contract";
import type { FileSystemConfig as UpstreamFsConfig } from "@morlay/dsh-fs";
import { LocalFileSystem } from "@morlay/dsh-fs";
import type { SandboxExecutionPolicy, SandboxMode } from "@morlay/dsh-sandbox/contract";
import { SandboxPolicy } from "@morlay/dsh-sandbox";
import { FileSystem } from "@morlay/dsh-fs";
import { inject, Injectable, type Context } from "@morlay/zephyr";
import { fromCordis } from "@morlay/zephyr/compat";
import { SandboxRules, type SandboxSettings } from "@morlay/configurable-sandbox/contract";
import { isPathUnder } from "./containment.ts";
import { hasMethodOf, serviceNamedOf, stringOf } from "./shape.ts";
import {
  compileRules,
  isDenied,
  isReadOnly,
  writableRootsWith,
  type CompiledRules,
} from "./rules.ts";

// 交给官方基类的配置：它认的两个字段（其余字段是本包自己的）。
export function upstreamFsConfigOf(settings: SandboxSettings) {
  return { cwd: settings.cwd, diffBasisMaxBytes: settings.diffBasisMaxBytes };
}

// 上游构造面的 ctx 类型：直接推导，不把 `@deepseek-ai/cordis` 引成依赖。
type UpstreamFsContext = ConstructorParameters<typeof LocalFileSystem>[0];

// deps 上的名字：上游实例按 `ctx.get("sandboxRules")` / `ctx.get("sandboxPolicy")` 读它们。
const RULES_DEP = "sandboxRules";
const POLICY_DEP = "sandboxPolicy";

/**
 * 判据：值是规则面（`source` 是这份代码真正调的那一格）。
 * @param value - 候选值。
 * @returns 能不能当 `SandboxRules` 用。
 */
function isSandboxRules(value: unknown): value is SandboxRules {
  // 判据查**这份代码真正调的两格**：`source()`（编规则）与 `settings()`（交给官方基类的配置）。
  return hasMethodOf(value, "source") && hasMethodOf(value, "settings");
}

/**
 * 判据：值是策略面（`defaultMode` 与 `resolve` 是这份代码真正用的两格）。
 * @param value - 候选值。
 * @returns 能不能当 `SandboxPolicy` 用。
 */
function isSandboxPolicy(value: unknown): value is SandboxPolicy {
  return stringOf(value, "defaultMode") !== undefined && hasMethodOf(value, "resolve");
}

/**
 * 按名字取一个**必需**的服务（装配清单保证它在，缺了就是装配错误）。
 * @param ctx - 上游 ctx。
 * @param name - 服务名。
 * @param judge - 判据。
 * @returns 服务面。
 * @throws 没有它（或形状不对）。
 */
function requiredServiceOf<T>(
  ctx: unknown,
  name: string,
  judge: (value: unknown) => value is T,
): T {
  const found = serviceNamedOf(ctx, name, judge);
  if (found === undefined) throw new TypeError(`[sandbox] 装配里没有 ${name}（或形状不对）`);
  return found;
}
@Injectable()
export class ConfigurableFileSystem extends LocalFileSystem {
  private readonly rules: SandboxRules;

  private readonly policy: SandboxPolicy;

  private readonly compiled = new Map<string, CompiledRules>();

  constructor(ctx: UpstreamFsContext, config: UpstreamFsConfig) {
    super(ctx, config);
    this.rules = requiredServiceOf(ctx, RULES_DEP, isSandboxRules);
    this.policy = requiredServiceOf(ctx, POLICY_DEP, isSandboxPolicy);
  }

  override get sandboxMode(): SandboxMode {
    return this.policy.defaultMode;
  }

  override async resolve(
    path: string,
    opts?: { cwd?: string; signal?: AbortSignal },
  ): Promise<FsTarget> {
    const target = await super.resolve(path, opts);
    this.assertNotDenied(
      this.rulesFor(this.policy.resolve().workspaceRoot),
      target.targetKey,
      target.displayPath,
    );
    return target;
  }

  override async writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome> {
    return super.writeText(
      await this.checkedTarget(target, sandboxPolicy),
      content,
      expected,
      signal,
    );
  }

  override async editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    return super.editText(await this.checkedTarget(target, sandboxPolicy), edit, expected, signal);
  }

  override async patchText(
    target: FsTarget,
    hunks: Parameters<LocalFileSystem["patchText"]>[1],
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    return super.patchText(
      await this.checkedTarget(target, sandboxPolicy),
      hunks,
      expected,
      signal,
    );
  }

  override async deleteFile(
    target: FsTarget,
    expected?: { version: FsVersion },
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsDeleteOutcome> {
    return super.deleteFile(await this.checkedTarget(target, sandboxPolicy), expected, signal);
  }

  override async moveFile(
    source: FsTarget,
    destination: FsTarget,
    options: Parameters<LocalFileSystem["moveFile"]>[2],
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsMoveOutcome> {
    const checkedSource = await this.checkedTarget(source, sandboxPolicy);
    const checkedDestination = await this.checkedTarget(destination, sandboxPolicy);
    return super.moveFile(checkedSource, checkedDestination, options, signal);
  }

  private assertNotDenied(
    rules: CompiledRules,
    canonicalTarget: string,
    displayPath: string,
  ): void {
    if (!isDenied(rules, canonicalTarget)) return;
    throw new FsError(
      `cannot access "${displayPath}": file access denied by the configured "--" rules`,
      "FS_SANDBOX_DENIED",
    );
  }

  private assertWritable(rules: CompiledRules, canonicalTarget: string, displayPath: string): void {
    this.assertNotDenied(rules, canonicalTarget, displayPath);
    if (!isReadOnly(rules, canonicalTarget)) return;
    throw new FsError(
      `cannot write "${displayPath}": path is read-only by the configured "r-" rule`,
      "FS_SANDBOX_DENIED",
    );
  }

  // 先过本包规则，再过官方模式围栏：`r-` / `--` 优先于可写根，但不放松 `read-only`。
  private async checkedTarget(
    target: FsTarget,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsTarget> {
    const policy = sandboxPolicy ?? this.policy.resolve();
    const rules = this.rulesFor(policy.workspaceRoot);
    this.assertWritable(rules, target.targetKey, target.displayPath);
    if (policy.mode === "danger-full-access") return target;
    if (policy.mode === "read-only") {
      throw new FsError(
        `cannot write "${target.displayPath}": file access denied under read-only mode`,
        "FS_SANDBOX_DENIED",
      );
    }

    const fresh = await super.resolve(target.displayPath);
    this.assertWritable(rules, fresh.targetKey, fresh.displayPath);
    for (const root of writableRootsWith(rules, policy)) {
      if (await isPathUnder(fresh.targetKey, root)) return fresh;
    }
    throw new FsError(
      `cannot write "${target.displayPath}": file access denied under workspace-write mode`,
      "FS_SANDBOX_DENIED",
    );
  }

  // 规则源是启动时读一次的那份：按工作区缓存编译结果。
  private rulesFor(workspaceRoot: string): CompiledRules {
    const cached = this.compiled.get(workspaceRoot);
    if (cached !== undefined) return cached;
    const compiled = compileRules(this.rules.source(), workspaceRoot);
    this.compiled.set(workspaceRoot, compiled);
    return compiled;
  }
}

@Injectable()
export class ConfigurableFsSandbox extends fromCordis(FileSystem, ConfigurableFileSystem) {
  // 注入字段必须是**普通属性**：装配期回填注入走 Object.keys(instance)，# 私有字段不可见。
  private readonly rulesSource = inject(SandboxRules);

  private readonly sandboxPolicyFace = inject(SandboxPolicy);

  override async onInit(ctx: Context): Promise<void> {
    await this.mount(ctx, upstreamFsConfigOf(this.rulesSource.settings()), {
      [RULES_DEP]: this.rulesSource,
      [POLICY_DEP]: this.sandboxPolicyFace,
    });
  }
}
