// **生成入口**：把「事实 → 投影 → 渲染」串起来，产出 `{ 本仓包 → 文件列表 }`。
//
// 四类产物：
//   A. `contextServices` 每条 → `{键}.contract.ts`（host）/ `{键}.contract.client.ts`（client）
//   B. `hasRemoteFace` 且有 `@Remote` 方法 → `{组名}.endpoint.ts`
//   C. brand（`src/brand.ts` / 包根铸造器）在契约面 re-export
//   D. 两面的 `index.ts`（`src/server/index.ts` **不生成**——它转出的是手写装配函数）
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DOMAINS, directoryOf, owners, upstreamsOf, type DomainEntry } from "./domains.ts";
import { readArtifactEndpoints } from "./endpoint-from-artifact.ts";
import type { remoteFactsOf } from "./endpoint.ts";
import {
  factsForDomain,
  readManifest,
  refineContextServices,
  validateDomains,
  type UpstreamFacts,
} from "./facts.ts";
import { eventsOf } from "./events.ts";
import {
  contextDeclarationsOf,
  membersOf,
  parsePackage,
  typeOriginsOf,
  type ContractMember,
} from "./project.ts";
import { parseSync, type ParsedFile } from "./oxc.ts";
import {
  typeReexportsBySpecifier,
  renderBrand,
  renderContract,
  renderEndpoint,
  renderEvents,
  renderIndex,
  renderTypeReexports,
  renderValueToken,
} from "./render.ts";
import { contractClassOf, contractFileNameOf } from "./render.ts";

/** 一个生成物。 */
export interface ArtifactFile {
  /** 相对仓库根的路径。 */
  readonly path: string;
  readonly text: string;
}

/** 一个本仓包的生成结果。 */
export interface PackageArtifacts {
  /** 本仓包名（`@morlay/dsh-shell`）。 */
  readonly owner: string;
  readonly files: readonly ArtifactFile[];
}

/** 生成参数。 */
export interface GenerateOptions {
  /** 上游根（`vendor/deepseek-harness`）。 */
  readonly upstreamRoot: string;
  /** 只生成这些上游包（空 = 映射里的全部）。 */
  readonly packages?: readonly string[];
  /**
   * 只生成这些**本仓包**的产物（空 = 全部）。
   *
   * 迁移按包推进时用它：一次只落一个包，提交粒度才是「一包一次」
   * （按上游包筛会把多个本仓包混在一批里）。
   */
  readonly owners?: readonly string[];
  /** 落盘（`false` = 只返回文本，供对照）。 */
  readonly write: boolean;
}

/**
 * 一个本仓包在仓库里的目录（先查 `packages/agent`，再 `packages/agent-ex`）。
 *
 * 不读 `pnpm-workspace.yaml`：只有两层可能，且这两层的目录名不能重复（`just audit` 守着
 * 「目录名 = 包名去 scope」），所以直接探两处比解析 workspace 更稳。
 * @param repoRoot - 仓库根。
 * @param owner - 本仓包名。
 * @returns 相对仓库根的目录；两处都没有时 `undefined`。
 */
async function layerDirOf(repoRoot: string, owner: string): Promise<string | undefined> {
  const dir = directoryOf(owner);
  // 三层都要查：映射里出现了 `@morlay/zephyr-app`（框架层），生成物也该落在它的 `src/contract/`。
  for (const layer of ["agent", "agent-ex", "zephyr"]) {
    const candidate = "packages/" + layer + "/" + dir;
    const text = await readFile(join(repoRoot, candidate, "package.json"), "utf8").catch(
      () => undefined,
    );
    if (text !== undefined) return candidate;
  }
  return undefined;
}

/**
 * 一个上游包的 endpoint 面（含承载 `@Remote` 的类名推断）。
 *
 * 承载类的类名 = `Context` 里那个 host 服务的**类型名**（`terminalController` 对应的 `TerminalController`）。
 * 不从组名推：组名是 `terminal`，类型名是 `TerminalController`，两者不同。
 * @param facts - 上游包事实。
 * @param upstreamRoot - 上游根。
 * @returns 方法面与 client 面的 Remote 类型名；生成不出时 `undefined`。
 */
async function endpointOf(
  facts: UpstreamFacts,
  upstreamRoot: string,
  owner: string,
): Promise<
  | readonly {
      readonly remote: NonNullable<ReturnType<typeof remoteFactsOf>>;
      readonly className: string;
      readonly signatures: ReadonlyMap<string, string>;
      readonly imports: ReadonlyMap<string, string>;
    }[]
  | undefined
> {
  if (!facts.hasRemoteFace || facts.dir === null) return undefined;
  const packageDir = join(upstreamRoot, facts.dir);
  // **从产物读**（`lib/typert.remote-client.ts`），不从源码 AST 推。见 `endpoint-from-artifact.ts`。
  const artifactPath = join(packageDir, "lib", "typert.remote-client.ts");
  const artifactText = await readFile(artifactPath, "utf8").catch(() => undefined);
  // **读不出必须响**，且要能区分两种原因（否则下次不知道是哪种）：
  //   ① 产物不存在 → 上游产物缺失，sync 不完整；
  //   ② 产物里没 descriptors / TypertRemoteMap → 产物结构变了，读法要跟着改。
  if (artifactText === undefined) {
    throw new Error(
      `${facts.name} 的 lib/typert.remote-client.ts 不存在，但清单里 hasRemoteFace=true。` +
        "\n  → 上游产物缺失，sync 不完整（重新跑 `just prebuild` 的 typert 步骤）。",
    );
  }
  const artifact = readArtifactEndpoints(artifactText, artifactPath);
  if (artifact === undefined) {
    throw new Error(
      `${facts.name} 的产物里找不到 descriptors 或 TypertRemoteMap。` +
        "\n  → 产物结构变了，读法要跟着改（见 endpoint-from-artifact.ts 的头注）。",
    );
  }
  const hostService = facts.contextServices.find((service) => service.side === "host");
  if (hostService === undefined) return undefined;
  // `client` 面的 Remote 类型名：`TerminalController` → `TerminalRemote`。
  const className = hostService.typeName.replace(/Controller$/u, "") + "Remote";
  // **一个上游包可能暴露多组 wire 面**（`api/settings-controller` 同时有 `credentials` 与 `settings`）。
  // 只取第一组会静默丢掉其余组（实测 `dsh-setting` 少生成了 `settings.endpoint.ts`）。
  return artifact.groups.map((group) => ({
    remote: {
      namespace: group.namespace,
      methods: group.methods.map((method) => ({
        name: method.name,
        mode: method.mode,
        parameters: method.parameters,
      })),
    },
    className,
    signatures: new Map(group.methods.map((method) => [method.name, method.signature])),
    // **承载者优先**（与 contract / events 同一条红线）：产物里的 import 是写死的上游包名，
    // 本仓有承载者时别直连上游那一面。
    imports: withOwnersFirst(artifact.imports, owner),
  }));
}
/**
 * 生成一批契约与端点。
 * @param options - 生成参数。
 * @returns 每个本仓包的产物（按包名排序、文件按路径排序）。
 * @throws 分域映射有问题时（拼错 / 多余 / 归属重复）。
 */
export async function generateContracts(
  options: GenerateOptions,
): Promise<PackageArtifacts[]> {
  const { upstreamRoot, write } = options;
  const repoRoot = join(upstreamRoot, "..", "..");
  const manifest = await readManifest(repoRoot);
  const problems = await validateDomains(manifest, upstreamRoot);
  if (problems.length > 0) {
    throw new Error(
      "分域映射有问题：\n" +
        problems.map((problem) => "  " + problem.upstream + ": " + problem.reason).join("\n"),
    );
  }
  // **空数组 = 不筛**（CLI 不带包名时 positionals 是 `[]`，不能当成「只生成 0 个」）。
  const only =
    options.packages === undefined || options.packages.length === 0
      ? undefined
      : new Set(options.packages);
  const results: PackageArtifacts[] = [];
  // 过期生成物（带 @generated 头注、但本次不再产出的旧文件）。
  const staleReport: string[] = [];
  const onlyOwners =
    options.owners === undefined || options.owners.length === 0
      ? undefined
      : new Set(options.owners);
  for (const owner of owners()) {
    if (onlyOwners !== undefined && !onlyOwners.has(owner)) continue;
    const layerDir = await layerDirOf(repoRoot, owner);
    if (layerDir === undefined) {
      throw new Error(
        "本仓包不存在：" + owner + "（映射里写了它，但 packages/{agent,agent-ex,zephyr} 都没有）",
      );
    }
    const facts = factsForDomain(owner, manifest).filter(
      (entry) => only === undefined || only.has(entry.name),
    );
    const files: ArtifactFile[] = [];
    const contractFiles: string[] = [];
    let eventCount = 0;
    // 兜底带出的类型转出（「HEAD 有、typeReexports 没声明」的清单，交人决定留不留）。
    const inheritedReport: { file: string; specifier: string; names: string[] }[] = [];
    // 走了特殊处置的服务（值令牌 / 空契约），供输出时打日志——**不静默跳过**。
    const skipped: string[] = [];
    const endpointFiles: string[] = [];
    for (const entry of facts) {
      const parsed =
        entry.dir === null ? undefined : await parsePackage(join(upstreamRoot, entry.dir));
      // A + C：每个 Context 服务一个契约文件（`noContract` 里的键跳过）。
      const domainEntry = upstreamsOf(owner).find((item) => item.upstream === entry.name);
      // **用上游源码补全 Context 成员的细信息**：清单只存「键 → 首个标识符」，
      // `import(...)` 型与 `typeof <值>` 型都不够（前者要路径、后者要知道它不是服务面）。
      const declarations =
        parsed === undefined ? new Map() : contextDeclarationsOf(parsed);
      const services = refineContextServices([...declarations.values()], entry.contextServices);
      for (const service of services) {
        if (domainEntry?.noContract?.includes(service.key) === true) continue;
        // **两种形态走 `InjectionToken`**（都不是 `abstract class`，见 `renderValueToken`）：
        // ① `typeof <值>`（`dshHomePath`）；
        // ② 上游用 `ctx.provide(键, …)` 挂的**值令牌**，类型是 interface/Record
        //    （`ConfiguredAgentIdentities extends Readonly<Record<…>>` —— 生成成 abstract class
        //    后 `keyof` 出 `string`，`AssertTrue<string>` 报 TS2344）。
        if (service.valueType === true || (await isProvidedValueToken(upstreamRoot, entry, service.key))) {
          const tokenName = contractNameOf(domainEntry, service.key, service.typeName);
          const tokenFile = contractFileNameOf(service, tokenName);
          files.push({
            path: layerDir + "/src/contract/" + tokenFile,
            text: renderValueToken(entry, service.key, service.typeName, tokenName),
          });
          contractFiles.push(tokenFile);
          skipped.push(`${entry.name}#${service.key} → 值令牌（InjectionToken）`);
          continue;
        }
        // **成员来源三选一**：`import(...)` 型要跟路径去读那个文件；普通型从本包解析结果投影。
        const members =
          service.importPath !== undefined && entry.dir !== null
            ? await importMembersOf(
                join(upstreamRoot, entry.dir),
                service.declaredIn,
                service.importPath,
                service.typeName,
              )
            : parsed === undefined
              ? []
              : membersOf(parsed, service.typeName);
        const className = contractNameOf(domainEntry, service.key, service.typeName);
        const fileName = contractFileNameOf(service, className);
        const contractText = renderContract(entry, service, members, {
          className,
          shape: shapeOf(domainEntry, service.key),
          wrappedField: wrappedFieldOf(domainEntry, service.key, service.typeName),
          // **必须传**：签名叫的是原文（`spec: JobSpec`），那些类型名各自要有 import。
          // 上轮漏了这一步，产物「有签名、没 import」而 lint 不红（可选参数不传也合法）。
          ...(parsed === undefined
            ? {}
            : {
                typeSpecifiers: await signatureSpecifiersOf(
                  parsed,
                  entry.name,
                  upstreamRoot,
                  owner,
                  new Set(members.flatMap((member) => member.typeRefs ?? [])),
                ),
              }),
        });
        // **类型转出**：契约面是门面，人声明的在前；HEAD 里有、人没声明的兜底带出（附 TODO）。
        const reexportSpecifier =
          service.side === "client" ? `${entry.name}/client` : entry.name;
        const declared = domainEntry?.typeReexports?.[entry.name] ?? [];
        const headReexports = await headTypeReexports(
          repoRoot,
          layerDir + "/src/contract/" + fileName,
        );
        // **本包说明符**的转出（人声明的在前，HEAD 兜底的在后）。
        const fromHead = headReexports.get(reexportSpecifier) ?? [];
        const inherited = fromHead.filter((name) => !declared.includes(name));
        const reexports = renderTypeReexports(reexportSpecifier, declared, inherited);
        // **跨包转出**（HEAD 里有、但不是本包说明符）：保留。
        //
        // 理由在门面的职责上：**消费方不必自己引上游**。让消费方直接从 `@deepseek-ai/dsh-sandbox`
        // import `SandboxMode`，就是每个消费方都直连上游——那正是 lint 的「非承载者不许直连上游」
        // 要禁的。实例：`sandbox-policy` 的契约转出 `dsh-sandbox` 的 `SandboxMode`。
        //
        // **那一行注释必须留着**：不然三个月后没人知道「为什么这个契约面转出别的包的类型」，
        // 第一个想清理的人就会删掉它。
        for (const [specifier, names] of headReexports) {
          if (specifier === reexportSpecifier) continue;
          reexports.push(
            "// 跨包转出：本契约的消费方需要它，避免各自直连上游。",
            `export type { ${[...names].sort().join(", ")} } from "${specifier}";`,
          );
        }
        files.push({
          path: layerDir + "/src/contract/" + fileName,
          text:
            reexports.length === 0
              ? contractText
              : contractText.replace(/\n$/u, "\n") + reexports.join("\n") + "\n",
        });
        if (inherited.length > 0) {
          inheritedReport.push({ file: fileName, specifier: reexportSpecifier, names: inherited });
        }
        contractFiles.push(fileName);
      }
      // E：上游事件（`interface Events` 的投影）。**上游的事件也是上游面**，所以生成；
      // 我们自己加的事件走 `_internal/events.ts`。
      if (parsed !== undefined) {
        const events = eventsOf(parsed);
        if (events.length > 0) {
          // **一上游包一文件**：一个 owner 接多个上游包时，合并成一个 `events.ts` 就看不出
          // 「这个事件属于哪个上游面」。分文件后与上游一一对应（`events.agent.ts` / `events.tools.ts`）。
          // 文件名与 `{name}.contract.ts` **同一套规则**：`{name}` 取上游包短名，
          // 于是三面（contract / events / endpoint）排序后自然按包聚在一起：
          // `agent.contract.ts` / `agent.events.ts` / `agent-default-model.contract.ts`。
          const eventFile = shortNameOf(entry.name) + ".events.ts";
          files.push({
            path: layerDir + "/src/contract/" + eventFile,
            text: renderEvents(
              entry,
              events,
              domainEntry?.eventNames ?? {},
              parsed === undefined ? undefined : eventTypeOriginsOf(parsed, entry.name, owner),
            ),
          });
          contractFiles.push(eventFile);
          // `events.ts` 在 index 里紧跟 `_internal` 之后（见 D 段的排序）。
          eventCount += events.length;
        }
      }
      // C：brand 的 re-export 单出一份（契约面转出，判据不看是否有人用）。
      if (entry.brandModulePath !== null || entry.brandCastFunctions.length > 0) {
        const fileName = brandFileNameOf(entry);
        files.push({ path: layerDir + "/src/contract/" + fileName, text: renderBrand(entry) });
        contractFiles.push(fileName);
      }
      // B：endpoint。
      const endpoints = await endpointOf(entry, upstreamRoot, owner);
      for (const endpoint of endpoints ?? []) {
        // **文件名用 kebab，组名才用驼峰**（`directoryPicker` 组 → `directory-picker.endpoint.ts`）。
        // 与所有其它产物一致；驼峰文件名会被判成两套命名风格并存。
        const fileName = kebabOf(endpoint.remote.namespace) + ".endpoint.ts";
        files.push({
          path: layerDir + "/src/endpoint/" + fileName,
          text: renderEndpoint(entry, endpoint.remote, endpoint.className, {
            imports: endpoint.imports,
            signatures: endpoint.signatures,
          }),
        });
        endpointFiles.push(fileName);
      }
    }
    // **写盘前的最后一道闸**：目标目录里有不在清单里的手写 `*.contract.ts` → 终止，
    // 绝不静默覆盖（那是毁数据）。手写契约该住 `_internal/`。
    // **endpoint 面同样要检查**（用户：「endpoint 的生成也是一样的规则」）。
    const endpointConflicts = await handwrittenConflicts(
      repoRoot,
      layerDir,
      endpointFiles,
      "endpoint",
    );
    const conflicts = [
      ...(await handwrittenConflicts(repoRoot, layerDir, contractFiles)),
      ...endpointConflicts,
    ];
    if (conflicts.length > 0 && write) {
      throw new Error(
        `${layerDir}/src/contract/ 里有手写的契约文件（不在本次生成清单里）：\n` +
          conflicts.map((name) => "  " + name).join("\n") +
          "\n三种处置：① 搬进 _internal/（手写契约的唯一的家）；" +
          "② 它对应的上游包没进分域映射（补 DOMAINS）；③ 它该由生成器接管（删手写的）。",
      );
    }
    // D：两面的 index（`src/server/index.ts` 不生成）。
    // `index.ts` 的转出顺序：`_internal/` 先（手写的），再 `events.ts`（上游事件），最后其余契约。
    // 这个顺序有语义：先看到「我们有自定义的」，再看到「上游的事件面」，最后是契约类。
    // `events.<短名>.ts` 按文件名自然排在 `e` 段，不需要特殊顺序——只有 `_internal/` 要排第一。
    const ordered = [...contractFiles].sort();
    if (ordered.length > 0 || (await hasInternalIndex(repoRoot, layerDir))) {
      // **保留手写 index.ts 的非契约转出**：词汇类型（`command-entry.ts`）、装饰器
      // （`command.decorator.ts`）不属于契约但属契约面，生成器不产它们——丢掉就是消费方找不到导出
      // （实测 `dsh-command` 丢 `CommandContribution` / `CommandEntry`，11 个 TS2305）。
      const indexRelative = layerDir + "/src/contract/index.ts";
      const handwritten = await handwrittenIndexExports(repoRoot, indexRelative);
      const generated = new Set(ordered);
      const extra: string[] = [];
      for (const name of handwritten) {
        if (generated.has(name) || name === "_internal/index.ts") continue;
        // **只留文件真的存在的**：手写版转出过的 `command-catalog.contract.ts` 可能已搬进
        // `_internal/`（那由 `_internal/index.ts` 转出），再转一次就是 TS2307。
        const exists = await readFile(
          join(repoRoot, layerDir, "src", "contract", name),
          "utf8",
        ).then(
          () => true,
          () => false,
        );
        if (exists) extra.push(name);
      }
      files.push({
        path: indexRelative,
        text: renderIndex(ordered, await hasInternalIndex(repoRoot, layerDir), extra),
      });
    }
    if (endpointFiles.length > 0) {
      files.push({ path: layerDir + "/src/endpoint/index.ts", text: renderIndex([...endpointFiles].sort()) });
    }
    // **过期生成物报告**：有 @generated 头注、但本次不再产出——删它零风险。
    const stale = await staleArtifacts(repoRoot, layerDir, {
      contract: contractFiles,
      endpoint: endpointFiles,
    });
    for (const path of stale) staleReport.push(path);
    files.sort((left, right) => left.path.localeCompare(right.path));
    if (write) {
      for (const file of files) {
        await mkdir(dirname(join(repoRoot, file.path)), { recursive: true });
        await writeFile(join(repoRoot, file.path), file.text);
      }
    }
    results.push({ owner, files });
  }
  // **报告，不自动删**（人可能正在看 diff）。调用方可用 `--prune` 让 CLI 删。
  if (staleReport.length > 0) {
    console.log("⚠ 过期生成物（本次不再产出，可安全删除）：");
    for (const path of staleReport) console.log("  " + path);
  }
  return results;
}

/**
 * 这个包的契约面有没有 `_internal/index.ts`（手写契约的转出口）。
 * @param repoRoot - 仓库根。
 * @param layerDir - 本仓包目录。
 * @returns 有则为 true。
 */
async function hasInternalIndex(repoRoot: string, layerDir: string): Promise<boolean> {
  const text = await readFile(
    join(repoRoot, layerDir, "src", "contract", "_internal", "index.ts"),
    "utf8",
  ).catch(() => undefined);
  return text !== undefined;
}
/**
 * 扫目标目录里「**带 `@generated` 头注、但不在本次生成清单里**」的文件（过期生成物）。
 *
 * 为什么需要：生成器是**幂等覆盖**，但不会删「不再产出的旧文件」。每改一次命名规则
 * （类名 / 文件名 / kebab），就产生一批孤儿——而它们看起来像正常产物，没人知道该删。
 *
 * 判据很硬：**头注是机器写的，不会骗人**。有头注 + 不在清单 → 它就是我们自己产的、现在不该存在了。
 * （这比「判断是不是手写」可靠得多。）
 *
 * **不自动删**：人可能正在看 diff。报告出来，删除由人确认（或 `--prune`）。
 * @param repoRoot - 仓库根。
 * @param layerDir - 本仓包目录。
 * @param generated - 本次生成的文件名（不含目录），按面分组。
 * @returns 过期生成物的相对路径（排序）。
 */
async function staleArtifacts(
  repoRoot: string,
  layerDir: string,
  generated: Readonly<Record<"contract" | "endpoint", readonly string[]>>,
): Promise<string[]> {
  const stale: string[] = [];
  for (const face of ["contract", "endpoint"] as const) {
    const dir = join(repoRoot, layerDir, "src", face);
    const expected = new Set(generated[face]);
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith(".ts") || name === "index.ts") continue;
      if (expected.has(name)) continue;
      const text = await readFile(join(dir, name), "utf8").catch(() => "");
      // **只认带 @generated 头注的**：手写文件不在此列（那是另一种孤儿，要人判）。
      if (!text.includes("@generated by @local/contract-generator")) continue;
      stale.push(layerDir + "/src/" + face + "/" + name);
    }
  }
  return stale.sort();
}
/**
 * 检查目标目录里有没有**不在生成清单里的手写契约**（`*.contract.ts`）。
 *
 * **绝不静默覆盖**：手写的 `*.contract.ts` 与生成的同名文件撞上就是毁数据。三种正确处置：
 * ① 搬进 `_internal/`（手写契约的唯一的家）；② 它对应的上游包没进分域映射（补映射）；
 * ③ 它其实该生成（删掉手写的，让生成器接管）。
 * @param repoRoot - 仓库根。
 * @param layerDir - 本仓包目录（`packages/agent/dsh-shell`）。
 * @param generated - 本次要生成的文件名（不含目录）。
 * @returns 冲突的手写文件名（排序）。
 */
async function handwrittenConflicts(
  repoRoot: string,
  layerDir: string,
  generated: readonly string[],
  face: "contract" | "endpoint" = "contract",
): Promise<string[]> {
  const dir = join(repoRoot, layerDir, "src", face);
  const names = await readdir(dir).catch(() => [] as string[]);
  const expected = new Set(generated);
  return names
    .filter((name) => name.endsWith(`.${face}.ts`) && !expected.has(name))
    .sort();
}
/**
 * 把「本仓有承载者」的上游说明符换成承载者出口。
 *
 * 与 `signatureSpecifiersOf` / `eventTypeOriginsOf` 同一条红线：
 * `@deepseek-ai/dsh-session` 在本仓有 `@morlay/dsh-session` 承载，别的包不许直连上游那一面。
 * @param imports - 类型名 → 说明符（来自上游产物）。
 * @param ownerPackage - 当前正在生成的本仓包（它自己是承载者时不换，否则自引成环）。
 * @returns 换过的新表。
 */
function withOwnersFirst(
  imports: ReadonlyMap<string, string>,
  ownerPackage: string,
): ReadonlyMap<string, string> {
  const ownerOfUpstream = new Map<string, string>();
  for (const entry of DOMAINS) ownerOfUpstream.set(entry.upstream, entry.owner);
  const next = new Map<string, string>();
  for (const [name, specifier] of imports) {
    const upstreamPackage = /^(@[^/]+\/[^/]+)/u.exec(specifier)?.[1] ?? specifier;
    const owner = ownerOfUpstream.get(upstreamPackage);
    next.set(name, owner !== undefined && owner !== ownerPackage ? owner + "/contract" : specifier);
  }
  return next;
}
/**
 * 契约签名里的类型名 → import 说明符。**三步按顺序判，不许跳。**
 *
 * ① 定位 T 在上游包里的真 home（该包源码里的 import / 定义）；
 * ② 查 `DOMAINS`：T 所属的上游包**在本仓有没有 owner**——
 *    有 → `@morlay/<owner>/contract`（分层红线：非承载者不许直连上游）；
 *    无 → `@deepseek-ai/<上游包>/<子路径>`（子路径按类型在哪个导出文件算，多数 `/types`）。
 *
 * **`owner 存在 ≠ 承载者转出了 T`**：owner 有、但那边的 `contract/index.ts` 没转出 T 时，
 * 写出去的 import 就是断链（TS2305）。那种情况要在承载者补 `export type { T } from "…"`，
 * **不许为了绕开它退回直连上游**。
 *
 * 反例（实测）：`dsh-compaction` 的事件载荷 `Session` 被写成 `@deepseek-ai/dsh-session`，
 * 而本仓 `@morlay/dsh-session` 承载那个面——那违反 `just audit` 的「非承载者不许直连上游」。
 * 生成器此前只看上游包名、不看我们的分层，所以每一处载荷类型都可能直连上游。
 * @param files - 该上游包的解析结果。
 * @param packageName - 上游包名。
 * @param upstreamRoot - 上游根（查该包的各子路径导出）。
 * @returns 类型名 → 说明符。
 */
async function signatureSpecifiersOf(
  files: readonly ParsedFile[],
  packageName: string,
  upstreamRoot: string,
  ownerPackage: string,
  needed: ReadonlySet<string>,
): Promise<Map<string, string>> {
  // **不要复用 `eventTypeOriginsOf`**：它已经做过一次承载者换算（把 specifier 换成
  // `@morlay/<owner>/contract`），再回到这里查 `ownerOfUpstream` 就查不到了——
  // 结果「本包自己就是承载者」的自引判断失效（实测生成了 `@morlay/dsh-job/contract` 自引）。
  // 这里要的是**原始**说明符。
  const origins = typeOriginsOf(files, packageName);
  for (const [name, specifier] of origins) {
    if (specifier.startsWith("./") || specifier.startsWith("../")) origins.set(name, packageName);
  }
  const ownerOfUpstream = new Map<string, string>();
  for (const entry of DOMAINS) ownerOfUpstream.set(entry.upstream, entry.owner);
  for (const [name, specifier] of origins) {
    // **只处理签名真正引用到的类型**：
    // `typeOriginsOf` 建的是**整包**的 import 表，里面有大量与本次契约无关的名字
    // （`import * as McpClient from './index.ts'` 也在内）。不过滤就会去为它们找导出入口，
    // 然后报「McpClient 不是类型」——而它压根不该被处理（实测 `dsh-agent`）。
    if (!needed.has(name)) continue;
    // **specifier 可能带子路径**（`@deepseek-ai/dsh-session/types`），
    // 而 `DOMAINS` 的键是**纯包名**——不剥离就查不到承载者（实测漏了 35 条）。
    const upstreamPackage = /^(@[^/]+\/[^/]+)/u.exec(specifier)?.[1] ?? specifier;
    const owner = ownerOfUpstream.get(upstreamPackage);
    // **`owner` 就是当前正在生成的那个包时，不能写 `@morlay/<自己>/contract`**：
    // 契约文件本身就在那个 contract 面里，从自己面的出口 import 自己是**循环**。
    // 这种情况直接引上游子路径——当前包就是承载者，不违反分层（非承载者才不许直连上游）。
    if (owner !== undefined && owner !== ownerPackage) {
      // **G10：先判会不会成环**。反向依赖时不走承载者出口，直连上游——
      // 分层优先于转出：`dsh-session` 的契约要用 `ReasoningEffortId`，而它永远不可能依赖 `dsh-agent`。
      // 这种情况下契约文件从上游引，就是它该做的事（契约本来就是上游声明的投影）。
      if (await dependsOn(repoRootOf(upstreamRoot), owner, ownerPackage)) {
        origins.set(name, owner === ownerPackage ? packageName : upstreamPackage + suffixOf(specifier, upstreamPackage));
        continue;
      }
      // **G11：承载者出口** —— 生成物自动补 `export type`，手写物标「等 M 阶段」。
      await ensureCarrierExportsType(repoRootOf(upstreamRoot), owner, name);
      origins.set(name, owner + "/contract");
      continue;
    }
    // **自投影短路在所有检查之前**：本包投影自己的上游时，那个包通过 `vendor` 路径解析，
    // 与「清不清单」「装没装」都无关（`@deepseek-ai/cordis` 永远不在清单里、
    // `@deepseek-ai/dsh-session` 从不进 `node_modules`——但它们都能解析）。
    if (upstreamPackage === packageName) {
      origins.set(name, await subpathOfType(upstreamRoot, packageName, name));
      continue;
    }
    // **G9：跨包的上游必须可解析**。清单里有、但 `node_modules` 里没有的（没装）写出去就是 TS2307，
    // 不许静默写（实测 `dsh-fs` 的 `PatchHunk` → `@deepseek-ai/dsh-fs-patch` 没装）。
    await assertUpstreamResolvable(repoRootOf(upstreamRoot), upstreamPackage, name);
  }
  return origins;
}

/**
 * 一个上游类型在它那个包里的**最佳子路径出口**。
 *
 * 试的顺序：`/types` → `/view` → `/brand` → 包根。找的是「哪个 `src/*.ts` 声明了它」，
 * 再看那个文件对应哪个导出入口；对不上时退回包根（不猜自定义子路径）。
 * @param upstreamRoot - 上游根。
 * @param packageName - 上游包名。
 * @param typeName - 类型名。
 * @returns 说明符（`@deepseek-ai/x/types` 这类）。
 */
/**
 * 一个上游类型在它那个包里的**真实导出入口**。**按 `exports` 逐个试，不许退回 `types` 蒙。**
 *
 * 之前只试 `types` / `view` / `brand` 三个硬编码候选，两个后果：
 * ① 自定义子路径（`model-selection-settings` 这种）必错；
 * ② `dsh-jobs` 的 `exports` 里根本没有 `./brand`（只有 `./types` / `./view` / `./src/*`），
 *    于是错写成 `@deepseek-ai/dsh-jobs/brand`——那个说明符解析不到。正确是走 wildcard：
 *    `@deepseek-ai/dsh-jobs/src/brand.ts`。
 * @param upstreamRoot - 上游根。
 * @param packageName - 上游包名。
 * @param typeName - 类型名。
 * @returns 说明符；找不到时抛错。
 * @throws 该包的 `exports` 里没有一个入口声明了这个类型——产物会 TS2305，必须当场响。
 */
async function subpathOfType(
  upstreamRoot: string,
  packageName: string,
  typeName: string,
): Promise<string> {
  // **只处理「看起来像类型名」的标识符**：
  // - 小写开头 → 函数名或值（`observeJobOutput` 来自 `ReturnType<typeof observeJobOutput>`）；
  // - **全大写**（`JOB_ERROR_CODES`）→ 常量，不是类型。
  // 两者都别去 exports 里找——找不到会误报「上游没导出它」。
  if (!/^[A-Z][A-Za-z0-9_]*$/u.test(typeName)) return "";
  if (/^[A-Z0-9_]+$/u.test(typeName) && typeName.length > 1) return "";
  // **先排除「值是常量」的情形**：`export const ProviderConfig = z.object({…})` 是 zod schema（值），
  // 不是类型。签名里出现它的地方是 `typeof ProviderConfig` 这类用法，抽成类型名就错了。
  // 判据很粗但够用：该包任意 `src/**/*.ts` 里出现 `export const <名字>` 或 `export declare const <名字>`。
  const valuePattern = new RegExp("export (?:declare )?const " + typeName + "[ :<=]", "u");
  const manifestForValue = await readManifest(join(upstreamRoot, "..", ".."));
  const valueDir = manifestForValue[packageName]?.dir;
  if (typeof valueDir === "string") {
    const { readdir: readdirOf, readFile: readFileOfValue } = await import("node:fs/promises");
    const sourceRoot = join(upstreamRoot, valueDir, "src");
    for (const name of await readdirOf(sourceRoot).catch(() => [] as string[])) {
      if (!name.endsWith(".ts") || name.endsWith(".d.ts")) continue;
      const text = await readFileOfValue(join(sourceRoot, name), "utf8").catch(() => "");
      if (valuePattern.test(text)) return "";
    }
  }
  const { readFile: readFileOf } = await import("node:fs/promises");
  const manifest = await readManifest(join(upstreamRoot, "..", ".."));
  const dir = manifest[packageName]?.dir;
  if (typeof dir !== "string") {
    throw new Error(packageName + ": 清单里没有它的目录，无法定位类型 " + typeName + " 的导出入口。");
  }
  const packageDir = join(upstreamRoot, dir);
  const packageJsonText = await readFileOf(join(packageDir, "package.json"), "utf8").catch(
    () => undefined,
  );
  if (packageJsonText === undefined) {
    throw new Error(packageName + ": 读不到 package.json，无法定位 " + typeName + " 的导出入口。");
  }
  const parsed: unknown = JSON.parse(packageJsonText);
  const exportsTable: unknown =
    typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "exports") : undefined;
  if (typeof exportsTable !== "object" || exportsTable === null) {
    throw new Error(
      packageName + ": package.json 没有 exports，无法定位 " + typeName + " 的导出入口。",
    );
  }
  // **三种声明形态都要认**：
  // - `interface X` / `type X =` / `class X`（直接定义）；
  // - **`export { X }`**（本地再导出）——`dsh-llm/src/error.ts` 是 `import { HarnessError } from '@deepseek-ai/dsh-error'`
  //   加 `export { HarnessError }`，只认前三种会误报「dsh-llm 没导出 HarnessError」。
  const pattern = new RegExp(
    [
      // **结尾允许换行**：`export interface X` 后面常常直接换行（
      // `ResolvedPiAiProviderProfile` 就是——只匹配 `[ <{=]` 会漏）。
      "(?:interface|type|class) " + typeName + "(?:[ <{=]|$)",
      "export \\{[^}]*\\b" + typeName + "\\b[^}]*\\}",
    ].join("|"),
    "gmu",
  );
  // **按 exports 的键逐个试**（包根 `.` 与 `./package.json` 跳过：包根拖宿主实现）。
  // **先试具体入口（`./types` / `./view`），再试 wildcard（`./src/*`）**：
  // 两者都能解析，但 `./types` 是上游**有意提供**的语义出口，`./src/types.ts` 只是内部路径的透出。
  // 排序上 `./src/*` < `./types`，不分组就会优先选到前者（实测产物写成了 `/src/types.ts`）。
  const exportKeys = Object.keys(exportsTable).sort((left, right) => {
    const wildcard = (key: string): number => (key.includes("*") ? 1 : 0);
    return wildcard(left) - wildcard(right) || left.localeCompare(right);
  });
  // **包根（`.`）也要试**：有些上游包只有包根一个入口（`dsh-agent-loop` 的 exports
  // 只有 `.` 与 `./locale/*`），跳过它就必然找不到任何类型。
  // 优先级仍放在最后——能走语义子路径就不走包根（包根会拖宿主实现）。
  for (const key of [...exportKeys, "."]) {
    if (key === "./package.json") continue;
    const target: unknown = Reflect.get(exportsTable, key);
    const targetPath = typeof target === "string" ? target : undefined;
    if (targetPath === undefined) continue;
    // **wildcard 入口**（`./src/*`）：在里面找声明了该类型的文件。
    if (key.includes("*")) {
      const found = await findTypeInWildcard(packageDir, targetPath, pattern);
      if (found !== undefined) return packageName + "/" + found;
      continue;
    }
    const text = await readFileOf(join(packageDir, targetPath), "utf8").catch(() => undefined);
    if (text === undefined) continue;
    // **只认 `pattern`**（interface / type / class / `export { X }` 四种形态）。
    // 不要用 `text.includes(typeName)` 兜底：那会把 `export const OAuthSchema`（值）也算成
    // 「这个入口声明了它」，于是产物写出一个指向值的 import——它不能当类型用（实测 `dsh-mcp-client`）。
    if (pattern.test(text)) {
      return packageName + "/" + key.replace(/^\.\//u, "");
    }
  }
  throw new Error(
    packageName +
      ": 它的 exports 里没有一个入口声明了 " +
      typeName +
      "。产物会 TS2305——要么那个类型确实不对外（换一种契约形状），要么上游 exports 要补一条。",
  );
}

/**
 * 在一个 wildcard 导出入口里找声明了某类型的文件。
 * @param packageDir - 包目录。
 * @param targetPath - wildcard 的目标模板（`./src/*`）。
 * @param pattern - 判定声明形态的正则。
 * @returns 包内相对路径（`src/brand.ts`）；找不到时 `undefined`。
 */
async function findTypeInWildcard(
  packageDir: string,
  targetPath: string,
  pattern: RegExp,
): Promise<string | undefined> {
  const { readdir: readdirOf, readFile: readFileOf } = await import("node:fs/promises");
  const root = targetPath.slice(0, targetPath.indexOf("*")).replace(/^\.\//u, "");
  const walk = async (relative: string): Promise<string | undefined> => {
    for (const item of await readdirOf(join(packageDir, relative), { withFileTypes: true }).catch(
      () => [],
    )) {
      const rel = relative + item.name;
      if (item.isDirectory()) {
        const nested = await walk(rel + "/");
        if (nested !== undefined) return nested;
        continue;
      }
      if (!item.name.endsWith(".ts") || item.name.endsWith(".d.ts")) continue;
      const text = await readFileOf(join(packageDir, rel), "utf8").catch(() => "");
      if (pattern.test(text)) return rel;
    }
    return undefined;
  };
  return walk(root);
}/**
 * events 签名里的类型 → import 说明符。
 *
 * 与 `typeOriginsOf` 的差别只有一处：**本包内的相对说明符换成包名**。
 *
 * `typeOriginsOf` 读的是上游源码里的 import 语句，那里写的是**上游内部的相对路径**
 * （`core/session/src/index.ts` 里 `Session` 是 `from "./types.ts"`）。而生成物是从本仓包看过去的，
 * 那个相对路径在生成物的目录里不存在（实测 `import type { Session } from "./index.ts"` → TS2307）。
 * 所以：相对说明符 → `@deepseek-ai/<本包>`（包根出口）。
 *
 * @param files - 该包的解析结果。
 * @param packageName - 本包名（上游包名）。
 * @returns 类型名 → 说明符。
 */
function eventTypeOriginsOf(
  files: readonly ParsedFile[],
  packageName: string,
  ownerPackage?: string,
): Map<string, string> {
  const origins = typeOriginsOf(files, packageName);
  const ownerOfUpstream = new Map<string, string>();
  for (const entry of DOMAINS) ownerOfUpstream.set(entry.upstream, entry.owner);
  for (const [name, specifier] of origins) {
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      origins.set(name, packageName);
      continue;
    }
    // **承载者优先**（与 `signatureSpecifiersOf` 同一条红线）：
    // `@deepseek-ai/dsh-session` 在本仓有 `@morlay/dsh-session` 承载，别的包不许直连上游那一面。
    const upstreamPackage = /^(@[^/]+\/[^/]+)/u.exec(specifier)?.[1] ?? specifier;
    const owner = ownerOfUpstream.get(upstreamPackage);
    if (owner !== undefined && owner !== ownerPackage) origins.set(name, owner + "/contract");
  }
  return origins;
}
/**
 * 这个 `Context` 键是不是**值令牌**（上游用 `ctx.provide(键, …)` 挂的值，不是服务类）。
 *
 * 为什么需要它：`ctx.provide(KEY, …)` 挂的值也可能是 interface 形态——
 * `ConfiguredAgentIdentities extends Readonly<Record<string, LauncherAgentIdentity>>` 就是：
 * 生成成 `abstract class` 后 `keyof` 出 `string`，`AssertTrue<string>` 报 TS2344。
 * 这种该走 `InjectionToken`（与 `typeof <值>` 同一支）。
 * @param upstreamRoot - 上游根。
 * @param facts - 上游包事实。
 * @param key - `Context` 的键。
 * @returns 是值令牌则为 true。
 */
async function isProvidedValueToken(
  upstreamRoot: string,
  facts: UpstreamFacts,
  key: string,
): Promise<boolean> {
  if (facts.dir === null) return false;
  const { readdir: readdirOf, readFile: readFileOf } = await import("node:fs/promises");
  const { join: joinPath } = await import("node:path");
  const pattern = new RegExp(`\\.provide\\(\\s*["\x27]${key}["\x27]`, "u");
  const walk = async (dir: string): Promise<boolean> => {
    for (const item of await readdirOf(dir, { withFileTypes: true }).catch(() => [])) {
      if (["node_modules", "dist", "__tests__", "tests"].includes(item.name)) continue;
      const path = joinPath(dir, item.name);
      if (item.isDirectory()) {
        if (await walk(path)) return true;
        continue;
      }
      if (!item.name.endsWith(".ts") || item.name.endsWith(".d.ts")) continue;
      const text = await readFileOf(path, "utf8").catch(() => "");
      if (pattern.test(text)) return true;
    }
    return false;
  };
  return walk(joinPath(upstreamRoot, facts.dir, "src"));
}
/**
 * `import("<路径>").X` 型的成员面：**相对声明所在文件**解析路径，落在包内就读那个文件投影。
 *
 * 上游 5 个 `Context` 成员是这种形态（`inputTriggers: import("./contract.ts").InputTriggerServiceContract`）。
 * `./contract.ts` 是相对**声明所在文件**的，不是相对包根——按包根拼会找不到。
 * @param packageDir - 该上游包的目录（绝对路径）。
 * @param importPath - `import("<路径>")` 的说明符。
 * @param typeName - 类型名。
 * @returns 成员列表；路径解析不出来或落在包外时为空。
 */
async function importMembersOf(
  packageDir: string,
  declaredIn: string | undefined,
  importPath: string,
  typeName: string,
): Promise<readonly ContractMember[]> {
  if (!importPath.startsWith("./") && !importPath.startsWith("../")) return [];
  const { resolve: resolvePath, dirname: dirOf } = await import("node:path");
  const { readFile: readFileOf } = await import("node:fs/promises");
  // **基准是声明所在文件**，不是包根：`sessions: import("./contract/sessions.ts")` 里的 `./`
  // 指 `src/client/index.ts` 那一层。按包根拼会找不到（实测过）。
  const base = declaredIn === undefined ? packageDir : dirOf(declaredIn);
  const target = resolvePath(base, importPath);
  // **落在包外**（跨包）→ 本卡不处理（那要先溯源分域，见报告）。
  if (!target.startsWith(resolvePath(packageDir))) return [];
  const text = await readFileOf(target, "utf8").catch(() => undefined);
  if (text === undefined) return [];
  // oxlint-disable-next-line node/no-sync -- oxc-parser 只有同步入口（纯 CPU 解析，不碰 IO）
  const file = parseSync(target, text);
  return membersOf([file], typeName);
}
/**
 * 手写 `index.ts` 里转出的**非契约**模块（`./command-entry.ts` / `./command.decorator.ts` 这类）。
 *
 * 为什么要有：生成器只转出自己产的文件（`*.contract.ts` / `*.events.ts`），而手写版的 `index.ts`
 * 还会转出**不属于契约但属契约面**的模块（词汇类型、装饰器）。丢掉它们 = 消费方找不到导出
 * （实测 `dsh-command` 丢了 `CommandContribution` / `CommandEntry`，11 个 TS2305）。
 * @param repoRoot - 仓库根。
 * @param relativePath - `index.ts` 相对仓库根的文件名。
 * @returns 转出的模块文件名（按文件名排序）；读不到时为空。
 */
async function handwrittenIndexExports(
  repoRoot: string,
  relativePath: string,
): Promise<string[]> {
  const text = await readFile(join(repoRoot, relativePath), "utf8").catch(() => undefined);
  if (text === undefined) return [];
  const names: string[] = [];
  for (const match of text.matchAll(/export \* from "\.\/([^"]+)";/gu)) {
    const name = match[1];
    if (name !== undefined) names.push(name);
  }
  return names.sort();
}
/**
 * 手写版（git HEAD）里的全部类型转出（说明符 → 类型名）。
 *
 * 返回**全部说明符**而不是单个：手写版会跨包转出（`sandbox-policy` 的契约转出 `dsh-sandbox` 的类型）。
 * 文件在 HEAD 里不存在（新包）时返回空。
 */
async function headTypeReexports(
  repoRoot: string,
  relativePath: string,
): Promise<Map<string, string[]>> {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const head = await promisify(execFile)("git", ["show", "HEAD:" + relativePath], {
    cwd: repoRoot,
    maxBuffer: 8 * 1024 * 1024,
  }).then(
    (result) => result.stdout,
    () => undefined,
  );
  if (head === undefined) return new Map();
  return typeReexportsBySpecifier(head);
}
/**
 * 驼峰 → kebab（`directoryPicker` → `directory-picker`）。
 *
 * 与 `render.ts` 的 `kebabOf` 同口径，但那个没导出——**文件名规则两处必须一致**，
 * 所以这里复制一份并在注释里点明（合并到一个模块反而会把渲染层与生成层耦合起来）。
 * @param value - 驼峰值。
 * @returns kebab 值。
 */
function kebabOf(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();
}
/**
 * 上游包名 → 短名（`@deepseek-ai/dsh-agent` → `agent`）。
 *
 * 用于 `events.<短名>.ts`：文件名要能一眼看出「这组事件来自哪个上游包」。
 * @param name - 上游包名。
 * @returns 短名。
 */
function shortNameOf(name: string): string {
  return name.replace("@deepseek-ai/", "").replace(/^dsh-/u, "");
}
/**
 * 契约类名：`contractNames` 覆盖优先，缺省按 `Context` 键推 PascalCase。
 * @param entry - 分域条目（可能没有覆盖表）。
 * @param key - `Context` 键。
 * @returns 类名。
 */
function contractNameOf(
  entry: DomainEntry | undefined,
  key: string,
  upstreamTypeName: string,
): string {
  // **缺省用上游 `Context` 里的类型名**，不是键的 PascalCase。
  //
  // 上游本来就给了名字，而且是**有语义的那个**：`agents` → `AgentRegistry`、`fs` → `FileSystem`、
  // `shell` → `ShellExecutor`。用键推 PascalCase 会得到 `Agents` / `Fs` / `Shell`——**主动丢信息**。
  //
  // 之前这里用键推是设计判断错误：把「读上游事实」误当成「猜语义」。
  const override = entry?.contractNames?.[key];
  if (override !== undefined) return override;
  // 类型名缺失时才退回键的 PascalCase（理论上不该发生）。
  return upstreamTypeName === "" ? contractClassOf(key) : upstreamTypeName;
}

/**
 * 契约形态：`contractShapes` 覆盖优先，缺省 `project`（我们替它实现这个面）。
 * @param entry - 分域条目（可能没有声明）。
 * @param key - `Context` 键。
 * @returns 形态。
 */
function shapeOf(entry: DomainEntry | undefined, key: string): "project" | "wrap" {
  return entry?.contractShapes?.[key] ?? "project";
}

/**
 * `wrap` 那一支的包装字段名：`wrappedFields` 覆盖优先，缺省按上游类型名推 camelCase。
 * @param entry - 分域条目。
 * @param key - `Context` 键。
 * @param typeName - 上游类型名（`ClientTerminals`）。
 * @returns 字段名。
 */
function wrappedFieldOf(
  entry: DomainEntry | undefined,
  key: string,
  typeName: string,
): string {
  const override = entry?.wrappedFields?.[key];
  if (override !== undefined) return override;
  // 首字母小写，**不拆词**：拆词规则在 `kebabOf` 里（给文件名用），这里是驼峰。
  return typeName.charAt(0).toLowerCase() + typeName.slice(1);
}
/**
 * brand 文件的名字（上游包名去 scope 与前缀 + `.brand.ts`）。
 * @param facts - 上游包事实。
 * @returns 文件名。
 */
function brandFileNameOf(facts: UpstreamFacts): string {
  const short = facts.name.replace("@deepseek-ai/", "").replace(/^dsh-/u, "");
  return short + ".brand.ts";
}

/**
 * 上游根 → 仓库根（`vendor/deepseek-harness` 往上两级）。
 * @param upstreamRoot - 上游根。
 * @returns 仓库根。
 */
function repoRootOf(upstreamRoot: string): string {
  return join(upstreamRoot, "..", "..");
}

/**
 * `owner` 是否依赖 `ownerPackage`（用本仓包的 `dependencies` / `peerDependencies` 判）。
 *
 * **反向依赖时不能走承载者出口**：那会成环。`dsh-command` 要 `conversation` 的 `ClientSessionContext`，
 * 而 `conversation` 依赖 `command`；`dsh-session` 要 `agent` 的 `ReasoningEffortId`，而 `agent` 依赖 `session`。
 * @param repoRoot - 仓库根。
 * @param owner - 承载者包名。
 * @param ownerPackage - 当前正在生成的包。
 * @returns 承载者依赖当前包时 true（会成环）。
 */
async function dependsOn(
  repoRoot: string,
  owner: string,
  ownerPackage: string,
): Promise<boolean> {
  const { readFile: readFileOf } = await import("node:fs/promises");
  const shortName = owner.replace(/^@[^/]+\//u, "");
  for (const layer of ["agent", "agent-ex", "zephyr"]) {
    const text = await readFileOf(
      join(repoRoot, "packages", layer, shortName, "package.json"),
      "utf8",
    ).catch(() => undefined);
    if (text === undefined) continue;
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return false;
    for (const field of ["dependencies", "peerDependencies", "devDependencies"]) {
      const table: unknown = Reflect.get(parsed, field);
      if (typeof table !== "object" || table === null) continue;
      if (Reflect.get(table, ownerPackage) !== undefined) return true;
    }
    return false;
  }
  return false;
}

/**
 * 从 `@scope/pkg/sub/path` 里剥出 `/sub/path`（`@scope/pkg` 本身给空串）。
 * @param specifier - 完整说明符。
 * @param upstreamPackage - 上游包名。
 * @returns 子路径（含前导 `/`）或空串。
 */
function suffixOf(specifier: string, upstreamPackage: string): string {
  return specifier.startsWith(upstreamPackage) ? specifier.slice(upstreamPackage.length) : "";
}

/**
 * **G11**：确保承载者的 contract 面转出了那个类型。
 *
 * 分两种：
 * - 承载者的 contract 是**生成物**（有 `@generated` 头注）→ 往 `src/contract/index.ts` 追加
 *   `export type { T } from "<承载者包名>"`；
 * - 承载者的 contract 是**手写物** → 打警告「等 M 阶段」，**不阻塞**（那个包迁移后自动变第一种）。
 * @param repoRoot - 仓库根。
 * @param ownerPackage - 承载者包名。
 * @param typeName - 类型名。
 */
async function ensureCarrierExportsType(
  repoRoot: string,
  ownerPackage: string,
  typeName: string,
): Promise<void> {
  const { readFile: readFileOf, readdir: readdirOf, writeFile: writeFileOf } = await import(
    "node:fs/promises",
  );
  const shortName = ownerPackage.replace(/^@[^/]+\//u, "");
  for (const layer of ["agent", "agent-ex", "zephyr"]) {
    const contractDir = join(repoRoot, "packages", layer, shortName, "src", "contract");
    const indexPath = join(contractDir, "index.ts");
    const indexText = await readFileOf(indexPath, "utf8").catch(() => undefined);
    if (indexText === undefined) continue;
    if (indexText.includes(typeName)) return;
    for (const name of await readdirOf(contractDir).catch(() => [] as string[])) {
      if (!name.endsWith(".ts") || name === "index.ts") continue;
      const text = await readFileOf(join(contractDir, name), "utf8").catch(() => "");
      if (text.includes(typeName)) return;
    }
    if (!indexText.includes("@generated by @local/contract-generator")) {
      console.warn(
        "⚠ " + ownerPackage + " 的 contract 是手写物，未转出 " + typeName + "（等 M 阶段迁移后自动修）。",
      );
      return;
    }
    const addition =
      "\n// 承载者出口补全（G11）：别的包的契约要用它，而承载者的生成物原本只出自己那一份。\n" +
      "export type { " + typeName + " } from \"" + ownerPackage + "\";\n";
    await writeFileOf(indexPath, indexText.trimEnd() + "\n" + addition);
    return;
  }
}

/**
 * **G9**：跨包的上游包必须能找到它的 `package.json`（清单 + vendor 目录都在）。
 *
 * 判据不查 `node_modules`：本仓的上游包通过 `vendor` 路径解析，装没装是另一件事。
 * 真正要拦的是「清单里没有 / 目录里没有 package.json」——那种写出去必然 TS2307。
 * @param repoRoot - 仓库根。
 * @param upstreamPackage - 上游包名。
 * @param typeName - 类型名（报错文案用）。
 * @throws 清单里没有、或目录里没有 package.json。
 */
async function assertUpstreamResolvable(
  repoRoot: string,
  upstreamPackage: string,
  typeName: string,
): Promise<void> {
  // **`@deepseek-ai/cordis` 是框架本身，不在 package-exports 清单里**——但它是所有包的
  // 直接依赖，一定能解析。豁免它，别让「清单里没有」被当成「不可解析」。
  if (upstreamPackage === "@deepseek-ai/cordis") return;
  const { readFile: readFileOf } = await import("node:fs/promises");
  const manifest = await readManifest(repoRoot);
  const dir = manifest[upstreamPackage]?.dir;
  if (typeof dir !== "string") {
    throw new Error(upstreamPackage + " 不在清单里，无法定位 " + typeName + " 的导出入口。");
  }
  const upstreamRoot = join(repoRoot, "vendor", "deepseek-harness");
  const manifestText = await readFileOf(join(upstreamRoot, dir, "package.json"), "utf8").catch(
    () => undefined,
  );
  if (manifestText === undefined) {
    throw new Error(
      upstreamPackage + " 的目录 " + dir + " 里没有 package.json，无法解析 " + typeName + "。",
    );
  }
}
