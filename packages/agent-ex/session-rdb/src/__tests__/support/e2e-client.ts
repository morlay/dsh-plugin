// 全链路用例的**浏览器半**装配（薄封装）：真 store + 上游端点客户端 + 真「进程内传输」（`LocalRemote`）。
//
// 换掉的只有「怎么到达宿主」——线上是 mux socket，这里是同一进程里的 `RemoteHandlers.invoke`
// （仓库认可的传输接缝，`@morlay/zephyr-app/testing` 的 `clientWithTransport`）。业务侧全是真实现。
// 装配本身与宿主半同一份（`base.ts` 的 `mountRows`）：清单在这里，机制在那里。
//
// `SessionController` 是**上游 composer 面**的最小记录型替身：草稿回填与窗口重建是上游
// `ClientSessions` + 输入面的职责，不在本包（真 composer 的端到端在 apps 层覆盖）。
import { SessionController, UiWorkspace } from "@morlay/dsh-conversation/contract";
import type { App } from "@morlay/zephyr";
import { Locale, Remote } from "@morlay/zephyr-app/client";
import { clientWithTransport } from "@morlay/zephyr-app/testing";
import { SessionEditorStore } from "../../ui/session-editor/session-editor.store.ts";
import { SessionEndpointClient } from "@morlay/dsh-session/ui";
import { NS, zh } from "../../ui/session-editor/locales.ts";
import type { SessionEditorKey } from "../../ui/session-editor/locales.ts";
import { mountRows, type MountedRows, type RowEntry } from "./base.ts";

/**
 * 上游 composer 面的替身：记录「撤回回填的草稿」与「窗口重建」，让本包自己的那两步可断言。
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

  /** 会话导航面（`uiWorkspace.openSession`）：只记「切到哪个会话」。 */
  openSession(sessionId: unknown): void {
    this.opened.push(String(sessionId));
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
  const composer = new ComposerStub();
  const rows = [
    { provide: SessionController, useValue: composer },
    { provide: UiWorkspace, useValue: composer },
    { provide: Locale, useValue: localeStub },
    // 三个动作都直连上游：这一行负责 `$mount` 上游 `session` 那份 descriptor（`remote.session` 才有面）。
    SessionEndpointClient,
    SessionEditorStore,
  ] as readonly RowEntry[];
  const app = await mountRows(clientWithTransport(host, rows));
  return {
    app,
    store: app.get(SessionEditorStore),
    composer,
    dispose: () => app.dispose(),
  };
}

// `Remote` 只是为了让类型面显式：`clientWithTransport` 已经按契约名发布，这里不额外提供。
export type { Remote };
