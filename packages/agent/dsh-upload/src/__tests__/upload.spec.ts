// `fileUploads` 的契约面语义：上游 `FileUploads` 的单槽 resolver——重复登记直接抛错、disposer 只撤自己
// 那次登记；以及这条行确实把上游实例接了上来（构造期会往 connection 登记 HTTP 上传路由）。
//
// 假件只有别的包的契约面（agent 目录 / 附件存储 / 连接）；命令注册表用真实现（上游 `CommandRuntime`
// 构造没有依赖）。本包的行是真的：不假实现、不断实现身份。
import { FILE_UPLOAD_PATH } from "@deepseek-ai/dsh-client-file-upload/src/protocol.ts";
import { CommandRegistryDefault } from "@morlay/dsh-command";
import { AgentDirectory } from "@morlay/dsh-agent";
import { AttachmentStore, AttachmentStoreDefault, provideAttachment } from "@morlay/dsh-attachment";
import { FileUploadStore } from "@morlay/dsh-upload";
import { provideUpload } from "@morlay/dsh-upload/server";
import { Connection, RemoteHandlersDefault } from "@morlay/zephyr-app";
import { bootstrapApplication, configure, Injectable, type App } from "@morlay/zephyr";
import { describe, expect, test, type AppEnvFixture } from "@morlay/zephyr-app/testing";

/**
 * 假 agent 目录：这条 spec 不解析会话，只要满足上游 `static inject` 的名字。
 *
 * 契约面是上游 `AgentRegistry` 的全部成员，所以逐条兑现——`get` / `list` 给空值（本 spec 只用到这两个），
 * 其余通道一律「没接」（抛错，不静默返回空值）。
 *
 * **白名单**（边界外 + 代价巨大）：真实现要真 agent 循环（LLM / 会话栈），属「代价巨大」那一类。
 * **代价**：这条替身盖住了 `FileUploads.stage(agent, …)` 的装配语义——上游按 **agent 身份**建收据
 * （`Map<Agent, …>`），所以 `get(id)` 必须回同一个对象、stage→commit 有生命周期。
 * 本 spec 里这两件事一次都没跑过（它只判 `registerAgentResolver` 的单槽语义与路由登记）。
 */
@Injectable()
class FakeAgentDirectory extends AgentDirectory {
  private readonly notWired = (): never => {
    throw new Error("upload spec 不碰 agent 目录");
  };

  get currentInitiator(): AgentDirectory["currentInitiator"] {
    return this.notWired();
  }

  get requireInitiator(): AgentDirectory["requireInitiator"] {
    return this.notWired();
  }

  get withInitiator(): AgentDirectory["withInitiator"] {
    return this.notWired();
  }

  get withoutInitiator(): AgentDirectory["withoutInitiator"] {
    return this.notWired();
  }

  get setFactory(): AgentDirectory["setFactory"] {
    return this.notWired();
  }

  get create(): AgentDirectory["create"] {
    return this.notWired();
  }

  get resume(): AgentDirectory["resume"] {
    return this.notWired();
  }

  get register(): AgentDirectory["register"] {
    return this.notWired();
  }

  get enter(): AgentDirectory["enter"] {
    return this.notWired();
  }

  get announce(): AgentDirectory["announce"] {
    return this.notWired();
  }

  get turnBoundaryOf(): AgentDirectory["turnBoundaryOf"] {
    return this.notWired();
  }

  get(): ReturnType<AgentDirectory["get"]> {
    return undefined;
  }

  list(): ReturnType<AgentDirectory["list"]> {
    return [];
  }
}


/** 假连接面（**宿主面**）：只兑现上游构造期用到的那一处——往宿主登记一条 streaming 路由。 */
@Injectable()
class FakeConnection extends Connection {
  readonly routes: { readonly path: string }[] = [];

  readonly fetch: Connection["fetch"] = {
    register: (route: never): (() => void) => {
      this.routes.push(route as { readonly path: string });
      return () => {};
    },
  } as Connection["fetch"];

  readonly rpc: Connection["rpc"] = {
    handle: () => async () => {},
    intercept: () => async () => {},
  } as Connection["rpc"];

  createSharedFetchHandler(): never {
    throw new Error("spec: 不建共享分派器");
  }

  admit(_request: never): never {
    throw new Error("spec: 不接连接");
  }

  readonly browserPeer = {} as Connection["browserPeer"];
}

async function boot(appEnv: AppEnvFixture): Promise<{ app: App; connection: FakeConnection }> {
  const app = await bootstrapApplication({
    // 顺序即装配顺序：`CommandRegistryDefault` 的契约面在它 onInit 之后才就位，
    // 所以 `fileUploads` 行（构造期就读 `ctx.commands`）必须排在它后面。
    providers: [
      FakeAgentDirectory,
      // 真附件存储：内容寻址落盘到**本用例**的数据根（`appEnv.values.dataDir` 就是那份临时目录）。
      // 以前这里是替身：`saveFile`/`readImage` 全抛、`fileHostPath` 恒 `undefined`——
      // 上传这条链在这个包里一次都没碰过磁盘（判据见 `.agents/standards/how-to-verify.md`）。
      ...provideAttachment(
        configure(AttachmentStoreDefault, { dshHome: appEnv.values.dataDir }),
      ),
      FakeConnection,
      CommandRegistryDefault,
      RemoteHandlersDefault,
      ...provideUpload(),
    ],
    timeoutMs: 10_000,
  });
  // 卸载登记在 `appEnv.onCleanup`：fixture 先卸它、再删临时目录（`onTestFinished` 跑在删目录之后，
  // 那会把 sessions / cache 写回已删的路径）。
  appEnv.onCleanup(() => app.dispose());
  // 按**契约**取：`FakeConnection` 的令牌是它继承的 `ClientConnection`（`app.get` 认令牌、不认实现类）。
  return { app, connection: app.get(Connection) as FakeConnection };
}

describe("fileUploads：上游单槽 resolver 语义", () => {
  test("装配期把上游的上传路由登记进连接面（这一行接的是上游实例）", async ({ appEnv }) => {
    const { app, connection } = await boot(appEnv);
    expect(typeof app.get(FileUploadStore).registerAgentResolver).toBe("function");
    expect(connection.routes.map((route) => route.path)).toEqual([FILE_UPLOAD_PATH]);
  });

  test("已登记时再次登记直接抛错；注销后可重新登记", async ({ appEnv }) => {
    const { app } = await boot(appEnv);
    const uploads = app.get(FileUploadStore);
    const resolve = async (): Promise<never> => {
      throw new Error("spec: 不解析会话");
    };

    const dispose = uploads.registerAgentResolver(resolve);
    expect(() => uploads.registerAgentResolver(resolve)).toThrow(/already registered/u);

    dispose();
    expect(() => uploads.registerAgentResolver(resolve)()).not.toThrow();
  });

  test("disposer 只撤自己那次登记：别人已经接管时它不再动槽位", async ({ appEnv }) => {
    const { app } = await boot(appEnv);
    const uploads = app.get(FileUploadStore);
    const first = async (): Promise<never> => {
      throw new Error("spec: 第一版解析器");
    };
    const second = async (): Promise<never> => {
      throw new Error("spec: 第二版解析器");
    };

    const disposeFirst = uploads.registerAgentResolver(first);
    disposeFirst();
    const disposeSecond = uploads.registerAgentResolver(second);
    // 旧 disposer 再跑一次不抛，也不会把后登记的那一个摘掉。
    expect(() => disposeFirst()).not.toThrow();
    expect(() => uploads.registerAgentResolver(second)).toThrow(/already registered/u);
    disposeSecond();
  });

  // 这条是这次换真存储**买到**的判据：以前 `fileHostPath` 恒 undefined、`saveFile` 直接抛，
  // 上传链在这个包里一次都没碰过磁盘——「附件到底写到哪儿」没有任何判据。
  test("附件真的落到本用例的数据根下（不写用户的真实 ~/.dsh）", async ({ appEnv }) => {
    const { app } = await boot(appEnv);
    const store = app.get(AttachmentStore);
    const saved = await store.saveFile({
      data: new TextEncoder().encode("附件正文\n"),
      name: "note.txt",
    });

    const hostPath = store.fileHostPath(saved);
    expect(hostPath, "真存储必须给出磁盘路径").toBeDefined();
    expect(
      hostPath?.startsWith(appEnv.values.dataDir),
      "落点必须在本用例的数据根下（旧替身恒 undefined，这条判据不可能存在）",
    ).toBe(true);
  });
});
