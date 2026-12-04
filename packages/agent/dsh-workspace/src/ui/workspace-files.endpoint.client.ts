// `WorkspaceFilesEndpoint` 的**客户端形态**：只消费、不实现。
//
// 六个方法都**显式转发**（不用 `@RemoteClient()` 的生成转发）：这里的 wire 是位置参数
// （`list(sessionId, path)`、`read(sessionId, path, range)` …），而生成转发的 unary 兜底是
// `invoke('<组>/<方法>', { request: 实参[0] })`——只包第一个实参，其余会丢。
//
// 挂载也归它自己（`onInit` 里 `$mount(remoteDescriptorsOf(WorkspaceFilesEndpoint))`）：右栏「文件夹」
// 标签与 `file` 资源 provider 都读 `remote.workspaceFiles`，那一面只有挂上 descriptor 之后才存在。
//
// `remote` 字段在这里显式声明：契约类不继承 `RemoteClientBase`（那个基类带 `inject(Remote)`，
// 而契约被宿主侧共用，宿主没有 `Remote` 这个服务）。
import type {
  WorkspaceByteReadOptions,
  WorkspaceDirectoryListing,
  WorkspaceFileBytes,
  WorkspaceFileRange,
  WorkspaceFileSearchRequest,
  WorkspaceFileSearchResult,
  WorkspaceFileStat,
  WorkspaceFileText,
  WorkspaceFileWatchFrame,
} from "@deepseek-ai/dsh-api-workspace-files";
import type { SessionId } from "@morlay/dsh-session/endpoint";
import { inject, type Context, type OnInit } from "@morlay/zephyr";
import { Remote, RemoteTransport } from "@morlay/zephyr-app/client";
import { remoteNamespaceOf } from "@morlay/zephyr-app/client/remote";
import { RemoteClient, groupNameOf, remoteDescriptorsOf } from "@morlay/zephyr-app/remote";
import { WorkspaceFilesEndpoint } from "@morlay/dsh-workspace/endpoint";

/** `remote.<组名>` 的变更流面：本类只用这一个方法（`invoke` 只回一个值，拿不到逐帧句柄）。 */
interface ChangesFace {
  changes(
    sessionId: SessionId,
    path: string,
    signal: AbortSignal,
  ): AsyncIterable<WorkspaceFileWatchFrame>;
}

/** 一层普通对象（下面每个守卫的第一道判据）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 这几个字段都是字符串。 */
function hasStrings(value: Record<string, unknown>, names: readonly string[]): boolean {
  return names.every((name) => typeof value[name] === "string");
}

/**
 * 目录清单：`path` 字符串 + `entries` 数组（类型上必需的两位；条目内部字段由消费方按需读）。
 * @param value - `invoke("list")` 的读数。
 * @returns 是目录清单为 `true`。
 */
function isDirectoryListing(value: unknown): value is WorkspaceDirectoryListing {
  return isRecord(value) && typeof value["path"] === "string" && Array.isArray(value["entries"]);
}

/**
 * 文件元信息：`absolutePath` 与 `version` 两个字符串（其余字段都可省略）。
 * @param value - `invoke("stat")` 的读数。
 * @returns 是元信息为 `true`。
 */
function isFileStat(value: unknown): value is WorkspaceFileStat {
  return isRecord(value) && hasStrings(value, ["absolutePath", "version"]);
}

/**
 * 一页文本：元信息 + `text` / `offset` / `lines` / `eof`。
 * @param value - `invoke("read")` 的读数。
 * @returns 是一页文本为 `true`。
 */
function isFileText(value: unknown): value is WorkspaceFileText {
  if (!isRecord(value) || !hasStrings(value, ["absolutePath", "version", "text"])) return false;
  return (
    typeof value["offset"] === "number" &&
    typeof value["lines"] === "number" &&
    typeof value["eof"] === "boolean"
  );
}

/**
 * 一段字节：元信息 + `data`（原生字节）/ `offset` / `eof`。
 * @param value - `invoke("readBytes")` 的读数。
 * @returns 是一段字节为 `true`。
 */
function isFileBytes(value: unknown): value is WorkspaceFileBytes {
  if (!isRecord(value) || !hasStrings(value, ["absolutePath", "version"])) return false;
  return (
    value["data"] instanceof Uint8Array &&
    typeof value["offset"] === "number" &&
    typeof value["eof"] === "boolean"
  );
}

/**
 * 搜索结论：`matches` 数组 + 两个布尔。
 * @param value - `invoke("search")` 的读数。
 * @returns 是搜索结论为 `true`。
 */
function isSearchResult(value: unknown): value is WorkspaceFileSearchResult {
  return (
    isRecord(value) &&
    Array.isArray(value["matches"]) &&
    typeof value["truncated"] === "boolean" &&
    typeof value["incomplete"] === "boolean"
  );
}

/**
 * `remote.<组名>` 上有没有变更流那一个方法。
 * @param value - `remoteNamespaceOf` 的读数。
 * @returns 有它为 `true`。
 */
function isChangesFace(value: unknown): value is ChangesFace {
  return isRecord(value) && typeof Reflect.get(value, "changes") === "function";
}

/**
 * 一段错误说明：`Error` 取 `message`，其余值原样转字符串。
 * @param error - 抛出来的东西。
 * @returns 可读的一行。
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `workspaceFiles` 组的客户端契约实例。 */
@RemoteClient()
export class WorkspaceFilesEndpointClient extends WorkspaceFilesEndpoint implements OnInit {
  /** 转发目标：`remote.workspaceFiles`（`$mount` 之后的调用面）。 */
  protected readonly remote = inject(Remote);

  /** 传输：转发走它（我们的组不注册进上游 `remote`）。 */
  protected readonly transport = inject(RemoteTransport);

  /**
   * 这一组的组名（wire 上的 `workspaceFiles`）：消费方拼 deps 键与按名字等挂载时用它，不手抄字符串。
   * @returns wire 上的组名。
   */
  get name(): string {
    return groupNameOf(this.constructor);
  }

  /**
   * 挂上这一组的 descriptor：客户端形态**自己挂自己那一组**，不另开 binding / mount 行。
   * @param ctx - 本行 ctx：disposer 挂在它上面，卸载随行 fiber。
   */
  async onInit(ctx: Context): Promise<void> {
    try {
      const dispose = await this.remote.$mount(remoteDescriptorsOf(WorkspaceFilesEndpoint));
      ctx.effect(() => dispose);
    } catch (error) {
      throw new Error(
        `挂载 remote.${groupNameOf(WorkspaceFilesEndpoint)} 失败：${messageOf(error)}`,
        {
          cause: error,
        },
      );
    }
  }
  /**
   * 列一个目录：wire 是 `{ sessionId, path }`（位置实参按 `parameters` 映射成命名参数）。
   * @param sessionId - 会话身份。
   * @param path - 目标路径。
   * @returns 目录清单。
   */
  override async list(sessionId: SessionId, path: string): Promise<WorkspaceDirectoryListing> {
    return this.checked("list", await this.invoke("list", { sessionId, path }), isDirectoryListing);
  }

  /**
   * 读一段文本：wire 是 `{ sessionId, path, range }`。
   * @param sessionId - 会话身份。
   * @param path - 目标路径。
   * @param range - 行窗口。
   * @returns 这一页的文本。
   */
  override async read(
    sessionId: SessionId,
    path: string,
    range: WorkspaceFileRange,
  ): Promise<WorkspaceFileText> {
    return this.checked(
      "read",
      await this.invoke("read", { sessionId, path, range }),
      isFileText,
    );
  }

  /**
   * 读字节：wire 是 `{ sessionId, path, options }`。
   * @param sessionId - 会话身份。
   * @param path - 目标路径。
   * @param options - 字节窗口。
   * @returns 原生字节。
   */
  override async readBytes(
    sessionId: SessionId,
    path: string,
    options: WorkspaceByteReadOptions,
  ): Promise<WorkspaceFileBytes> {
    return this.checked(
      "readBytes",
      await this.invoke("readBytes", { sessionId, path, options }),
      isFileBytes,
    );
  }

  /**
   * 文件元信息：wire 是 `{ sessionId, path }`。
   * @param sessionId - 会话身份。
   * @param path - 目标路径。
   * @returns 文件元信息。
   */
  override async stat(sessionId: SessionId, path: string): Promise<WorkspaceFileStat> {
    return this.checked("stat", await this.invoke("stat", { sessionId, path }), isFileStat);
  }

  /**
   * 搜索：wire 是 `{ sessionId, request }`。
   * @param sessionId - 会话身份。
   * @param request - 查询与范围。
   * @returns 命中结果。
   */
  override async search(
    sessionId: SessionId,
    request: WorkspaceFileSearchRequest,
  ): Promise<WorkspaceFileSearchResult> {
    return this.checked(
      "search",
      await this.invoke("search", { sessionId, request }),
      isSearchResult,
    );
  }

  /**
   * 变更流：走 `$mount` 之后的 `remote.workspaceFiles` 面（流要有逐帧句柄，`invoke` 只回一个值）。
   * @param sessionId - 会话身份。
   * @param path - 目标路径。
   * @param signal - 取消信号。
   * @returns 逐帧的变更。
   */
  override changes(
    sessionId: SessionId,
    path: string,
    signal: AbortSignal,
  ): AsyncIterable<WorkspaceFileWatchFrame> {
    const face = remoteNamespaceOf(this.remote, this.name);
    if (!isChangesFace(face)) {
      throw new Error(`remote.${this.name} 还没有挂载：流式方法要等 $mount 之后才能调`);
    }
    return face.changes(sessionId, path, signal);
  }

  /**
   * 一次 unary 调用：端点名由组名（契约上的 `@RemoteGroup`）与方法名拼出，不另写字符串表。
   * @param method - 方法名。
   * @param args - wire 的命名参数。
   * @returns 宿主给的原样值。
   */
  private async invoke(method: string, args: Readonly<Record<string, unknown>>): Promise<unknown> {
    return await this.transport.invoke(`${this.name}/${method}`, { args });
  }

  /**
   * 一次 unary 调用的返回值：按契约里的形状校验一次，不是就抛（带组名、方法名与读数）。
   * @param method - 方法名（报错用）。
   * @param value - `invoke` 交回的值。
   * @param is - 该方法的返回类型守卫。
   * @returns 收窄后的返回值。
   * @throws Error 返回值不是契约里的形状。
   */
  private checked<T>(method: string, value: unknown, is: (candidate: unknown) => candidate is T): T {
    if (is(value)) return value;
    throw new Error(
      `remote.${this.name}/${method} 的返回不是契约里的形状：${JSON.stringify(value)?.slice(0, 200) ?? String(value)}`,
    );
  }
}
