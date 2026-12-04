// 全链路用例的**浏览器半**装配（薄封装）：真 store + 上游端点客户端 + 真「进程内传输」（`LocalRemote`）。
//
// 换掉的只有「怎么到达宿主」——线上是 mux socket，这里是同一进程里的 `RemoteHandlers.invoke`
// （仓库认可的传输接缝，`@morlay/zephyr-app/testing` 的 `clientWithTransport`）。业务侧全是真实现。
// 装配本身与宿主半同一份（`base.ts` 的 `mountRows`）：清单在这里，机制在那里。
//
// `SessionController` 是**上游 composer 面**的最小记录型替身：草稿回填与窗口重建是上游
// `ClientSessions` + 输入面的职责，不在本包（真 composer 的端到端在 apps 层覆盖）。
import { SessionController, UiWorkspace } from "@morlay/dsh-conversation/contract";
import { SessionId } from "@morlay/dsh-session/contract";
import type { App } from "@morlay/zephyr";
import { Locale, Remote } from "@morlay/zephyr-app/client";
import { remoteNamespaceOf } from "@morlay/zephyr-app/client/remote";
import { clientWithTransport } from "@morlay/zephyr-app/testing";
import { recordView } from "../../data/record.ts";
import { SessionEditorStore } from "../../ui/session-editor/session-editor.store.ts";
import { SessionEndpointClient } from "@morlay/dsh-session/ui";
import { NS, zh } from "../../ui/session-editor/locales.ts";
import type { SessionEditorKey } from "../../ui/session-editor/locales.ts";
import { mountRows, type MountedRows, type RowEntry } from "./base.ts";

/**
 * 上游 composer 面的替身：记录「撤回回填的草稿」与「窗口重建」，让本包自己的那两步可断言。
 *
 * 它还顶着 `UiWorkspace` 与 `SessionController` 两个令牌：`fork` / `archiveSession` **透传真 wire**
 * （本包要判的是「走哪个入口、什么顺序」，不是客户端目录怎么长），其余成员是记录型替身。
 */
export class ComposerStub {
  /** 每次 `setDraft` 的会话与文本。 */
  readonly drafts: Array<{ sessionId: string; text: string }> = [];

  /** 每次 `resync`（窗口重建）的会话。 */
  readonly resyncs: string[] = [];

  /** 每次退化成刷列表的会话。 */
  readonly refreshes: string[] = [];

  /** 每次切过去的会话（派生之后应当切到子会话）。 */
  readonly opened: string[] = [];

  /**
   * 跨面的调用序列（`fork` / `open` / `archive`）：派生→回填→切→归档的**顺序**判据。
   *
   * 顺序就是体验：归档落在切之前的话，`uiWorkspace.archiveSession` 的 `clearMain()` 会把主视图先清空
   * （父会话消失 → 空态 → 子会话出现），用户看到的是跳。
   */
  readonly trace: string[] = [];

  /**
   * @param remote - 延迟取的真 `Remote`（装配要等 mount 之后才有这个令牌）。
   */
  constructor(private readonly remote: () => Remote) {}

  /** `sessions.fork`（透传真 wire）：子会话 id 由宿主铸。 */
  async fork(opts: { sessionId: string; atSeq?: number }): Promise<string> {
    this.trace.push(`fork:${opts.sessionId}@${String(opts.atSeq)}`);
    // 方法表按名字取、按原绑定调用（回落面是 `this` 敏感的）；应答按记录读。
    const face = remoteNamespaceOf(this.remote(), "session");
    const fork = face?.["fork"];
    if (typeof fork !== "function") throw new Error("remote.session.fork 还没挂上");
    const outcome = recordView(
      await Promise.resolve(
        Reflect.apply(fork, face, [
          {
            sessionId: SessionId(opts.sessionId),
            ...(opts.atSeq === undefined ? {} : { atSeq: opts.atSeq }),
          },
        ]),
      ),
    );
    const childId: unknown = recordView(outcome?.["value"])?.["sessionId"];
    // wire 上是裸字符串：形状不对就是失败，不替宿主猜（`String(undefined)` 那种静默会变成假绿）。
    if (outcome?.["ok"] === false || typeof childId !== "string") {
      const message = recordView(outcome?.["error"])?.["message"];
      throw new Error(typeof message === "string" ? message : "session/fork 没有返回子会话 id");
    }
    return childId;
  }

  /** `uiWorkspace.archiveSession`（透传真 wire）。 */
  async archiveSession(sessionId: string): Promise<void> {
    this.trace.push(`archive:${sessionId}`);
    const face = remoteNamespaceOf(this.remote(), "workspace");
    const archiveSession = face?.["archiveSession"];
    if (typeof archiveSession !== "function") throw new Error("remote.workspace.archiveSession 还没挂上");
    const outcome = recordView(
      await Promise.resolve(Reflect.apply(archiveSession, face, [{ sessionId: SessionId(sessionId) }])),
    );
    if (outcome?.["ok"] === false) {
      const message = recordView(outcome?.["error"])?.["message"];
      throw new Error(typeof message === "string" ? message : "workspace/archiveSession 失败");
    }
  }

  binding(sessionId: string): unknown {
    return {
      session: {
        resync: async () => {
          this.resyncs.push(sessionId);
        },
      },
    };
  }

  scope(sessionId: string): unknown {
    return {
      get: (name: string): unknown =>
        name === "conversation"
          ? {
              input: {
                for: () => ({
                  setDraft: (text: string) => {
                    this.drafts.push({ sessionId, text });
                  },
                }),
              },
            }
          : undefined,
    };
  }

  async refresh(): Promise<void> {
    this.refreshes.push("*");
  }

  /** 会话导航面（`uiWorkspace.openSession`）：只记「切到哪个会话」，但在跨面序列里留一格。 */
  openSession(sessionId: unknown): void {
    this.opened.push(String(sessionId));
    this.trace.push(`open:${String(sessionId)}`);
  }
}

/** 一份浏览器半装配。 */
export interface Client {
  readonly app: MountedRows;
  readonly store: SessionEditorStore;
  readonly composer: ComposerStub;
  dispose(): Promise<void>;
}

// 字典面：真字典（断言才落得住 DOM 上的文案），绑定面按结构用。
const localeStub = {
  register: () => () => {},
  bind: (ns: string) =>
    ns === NS
      ? (key: SessionEditorKey, params?: Record<string, unknown>): string => {
          const template = zh[key];
          if (params === undefined) return template;
          return Object.entries(params).reduce(
            (text, [name, value]) => text.replace("{" + name + "}", String(value)),
            template,
          );
        }
      : (key: string) => key,
  getSnapshot: () => ({ revision: 0 }),
  subscribe: () => () => {},
};

/**
 * 起一份浏览器半装配：它的 `remote.invoke` 直接打到宿主那份真 `RemoteHandlers`。
 *
 * 传输由 `clientWithTransport(host, …)` 接到宿主的执行面上——不把 host 的 `RemoteHandlers`
 * 塞进 client 装配（那是 host 的事，同 ctx 会抢服务名）。
 * @param host - 宿主的 `App`（`startHost()` 的 `app`）。
 * @returns 装配面（真 store + 记录型 composer 面）。
 */
export async function startClient(host: App): Promise<Client> {
  // 真 `Remote` 要等 mount 之后才在装配里：stub 的那些透传成员按需取。
  let mounted: MountedRows | undefined;
  const composer = new ComposerStub(() => {
    if (mounted === undefined) throw new Error("浏览器半装配还没完成");
    return mounted.get(Remote);
  });
  const rows = [
    { provide: SessionController, useValue: composer },
    { provide: UiWorkspace, useValue: composer },
    { provide: Locale, useValue: localeStub },
    // 三个动作都直连上游：这一行负责 `$mount` 上游 `session` 那份 descriptor（`remote.session` 才有面）。
    SessionEndpointClient,
    SessionEditorStore,
  ] as readonly RowEntry[];
  const app = await mountRows(clientWithTransport(host, rows));
  mounted = app;
  return {
    app,
    store: app.get(SessionEditorStore),
    composer,
    dispose: () => app.dispose(),
  };
}

// `Remote` 只是为了让类型面显式：`clientWithTransport` 已经按契约名发布，这里不额外提供。
export type { Remote };
