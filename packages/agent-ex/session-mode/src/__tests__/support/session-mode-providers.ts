// session-mode 的**测试装配清单**（本仓的装配方式：`bootstrapApplication` + `ProviderList`）。
//
// headless 一条：骨架 + 会话 + 投影 + 执行器 + 循环本体 + 通道/收口/工具说明/模式。
// **不装 wire**（端点行要 `remote-handlers`，headless 不依赖 remote）。
import {
  configure,
  without,
  type ProviderFeature,
  type ProviderEntry,
  type ProviderList,
} from "@morlay/zephyr";
import { loopTestProviders } from "@morlay/dsh-agent-loop/testing";
import { AppEnv } from "@morlay/zephyr-app";
import { createTestingAppEnv } from "@morlay/zephyr-app/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { StorageJsonDefault, provideStorage, provideStorageJson } from "@morlay/dsh-storage";
import { StorageDomain } from "@morlay/dsh-storage/contract";
import { provideSessionMode } from "../../session-mode.provide.ts";
import { ContextChannel } from "../../context-assembler.provide.ts";
import { ContextAssemblerDefault } from "../../context-assembler.service.ts";
import { ToolGuidance } from "../../tool-guidance.service.ts";
import { SessionModeDefault } from "../../session-mode.service.ts";

/** 测试装配的选项（都可省）。 */
/** `configure` 的补丁类型：从它自己的签名取（`DeepPartial<ConfigOf<P>>`），不另抄一份。 */
type PatchOf<C extends new (...args: never[]) => unknown> = Parameters<typeof configure<C>>[1];

export interface SessionModeTestOptions {
  /** 通道配置（`keep` / `suppress` / `replace`）；`false` 表示不装通道那一行。 */
  readonly channel?: PatchOf<typeof ContextChannel> | false;
  /** 工具说明的配置；`false` 表示不装那一行。 */
  readonly guidance?: PatchOf<typeof ToolGuidance> | false;
  /** 模式本体的配置；`false` 表示不装那一行。 */
  readonly modes?: PatchOf<typeof SessionModeDefault> | false;
  /** 通道本体：`false` 表示不装，也可以给一个自己的实现类替掉默认那份（spec 用记录器时）。 */
  readonly assembler?: false | (new () => unknown);
  /** 提示词配置（透传给 `SystemPromptDefault`）。 */
  readonly systemPrompt?: Record<string, unknown>;
  /**
   * 存储域：`{ root }` 装真 json 后端 + 真域行（根目录在 `root/storages`）；
   * `{ domain }` 把域换成一个替身（写失败这类用例用它）。不写就是**没有存储域**（headless 形态）。
   */
  readonly storage?: { readonly root: string } | { readonly domain: object };
  /**
   * 数据根（`AppEnv.dataDir`）：用户模式定义落在 `<dataRoot>/modes`。
   *
   * 省略时开一份临时目录（见 {@link tempDataRoot}）：`SessionModeDefault` 是**必需**注入
   * `AppEnv`（用户数据静默丢比装配期报错难查得多），所以无论要不要读用户模式，装配都得有一条。
   */
  readonly dataRoot?: string;
}

/**
 * 存储面的装配条目。
 * @param option - `storage` 选项。
 * @returns 条目清单；没有存储域时是空的。
 */
function storageProviders(option: SessionModeTestOptions["storage"]): ProviderEntry[] {
  if (option === undefined) return [];
  if ("domain" in option) {
    // 域令牌直接给一个值（替身，或外面已经起好的一套真栈的包装）：不装 hub、也不装真域行。
    return [{ provide: StorageDomain, useValue: option.domain }];
  }
  // 真后端：hub + 域行 + 上游 json 后端，根目录落在临时目录下（与装配面的顺序一致：后端在域行之后）。
  return [
    ...provideStorage(),
    ...provideStorageJson(configure(StorageJsonDefault, { root: `${option.root}/storages` })),
  ];
}

/**
 * 一份临时数据根（`AppEnv.dataDir` 的替身）。
 *
 * 同步建目录：`sessionModeTestProviders` 的调用点大多在 `providers:` 字面量里，拿不到 await；
 * 清理挂在本用例的 `onTestFinished` 上（因此只能在 test 体内调）。
 * @returns 空的数据根目录。
 */
export function tempDataRoot(): string {
  // 装配清单（`ProviderList`）是**同步值**：`sessionModeTestProviders()` 与它的 `providers:` 调用点都拿不到 await。
  // oxlint-disable-next-line node/no-sync -- 同上：一处 mkdtemp，不进热路径，异步化会把整条装配链改成 Promise。
  const root = mkdtempSync(join(tmpdir(), "session-mode-data-"));
  // oxlint-disable-next-line node/no-sync -- `onTestFinished` 的回调在卸载阶段同步执行；`rmSync` 才保证目录在 worker 退出前删掉。
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * headless 层的测试装配清单。
 * @param options - 通道 / 工具说明 / 提示词 / 数据根的覆盖。
 * @returns 条目清单。
 */
export function sessionModeTestProviders(options: SessionModeTestOptions = {}): ProviderList {
  const base = loopTestProviders(
    options.systemPrompt === undefined ? {} : { systemPrompt: options.systemPrompt },
  );
  // 通道与工具说明都在 `provideSessionMode()` 的清单里：用 `configure` 覆盖、`without` 剔除，
  // 不能再各装一份（同一服务注册两次会抛 `has been registered`）。
  const features: ProviderFeature[] = [
    ...(options.assembler === false
      ? [without(ContextAssemblerDefault)]
      : options.assembler === undefined
        ? []
        : [without(ContextAssemblerDefault)]),
    options.channel === false
      ? without(ContextChannel)
      : configure(ContextChannel, options.channel ?? {}),
    options.guidance === false
      ? without(ToolGuidance)
      : configure(ToolGuidance, options.guidance ?? {}),
    options.modes === false
      ? without(SessionModeDefault)
      : configure(SessionModeDefault, options.modes ?? {}),
  ];
  // `provideSessionMode` 本身就是 `provide(list, defaults)` 的产物：features 直接传给它，
  // 不要在外面再包一层 provide（否则服务会被注册两次）。
  const replacement =
    options.assembler === undefined || options.assembler === false ? [] : [options.assembler];
  // 存储域排在模式行之前装：`SessionModeDefault` 的 `inject.optional(StorageDomain)` 因此解析到真实现。
  return [
    ...base,
    // 数据根是部署值：测试直接给值（`modes/*.toml` 与 storages 都落在它下面）。
    {
      provide: AppEnv,
      useValue: createTestingAppEnv({ root: options.dataRoot ?? tempDataRoot() }),
    },
    ...replacement,
    ...storageProviders(options.storage),
    ...provideSessionMode(...features),
  ];
}
