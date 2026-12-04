// 上游 `SessionManager` 要的三组面：`session` 以**会话域的 `SessionEndpointClient`** 为主，
// `commands` / `subagents` 接 `Remote` 的 namespace。
//
// 为什么一元方法不走 namespace：`Remote.session` 要 `$mount` 之后才存在，而 `SessionRemote`
// 是装配时就有的契约服务（所有 spec 的替身都实现它）。接 namespace 会让测试替身失效
// （「会话组还没挂上时 `list` 不是函数」），也会把"装配期就能用"变成"必须等 $mount"。
//
// 为什么流式方法反过来走 namespace：`follow` / `control` 这类长流只在真机上有生成面，
// 契约服务不声明它们——声明了，每个只关心目录的替身都得再实现一遍空流。
// 流面（`RemoteStream` / `carrierFailure` / `RemoteStreamOptions`）的承载者是框架层：从它的浏览器 remote 面取。
import {
  RemoteStream,
  carrierFailure,
  type RemoteStreamOptions,
} from "@morlay/zephyr-app/client/remote";
import type { SessionRemotes } from "@deepseek-ai/dsh-api-session-controller/src/client/sessions/remotes.ts";
import type { CommandRunner } from "@morlay/dsh-command/contract";
import { splitCommandLine } from "@morlay/dsh-command/endpoint";
import type { ClientConnection, Remote } from "@morlay/zephyr-app/client";
import type { SessionEndpointClient } from "@morlay/dsh-session/ui";
import { failureOf } from "@morlay/zephyr-app/remote";
import { isForwardedFace } from "./forwarded-face.ts";
import { namespaceOf } from "./remote-namespace.ts";

/**
 * 没有连接面时的单代 generation：纯数据面测试按一代跑，重连等待永不触发。
 * @returns 恒定的一代。
 */
function singleGeneration(): Pick<ClientConnection["generation"], "getSnapshot" | "subscribe"> {
  return {
    getSnapshot: () => ({ id: 0, host: { home: "" } }),
    subscribe: () => () => {},
  };
}


/**
 * 把一次调用结果转发出去：逐帧面（异步迭代器）原样给，一元结果包成上游要的 `RemoteResult`。
 * @param outcome - 成员调用返回的 Promise 或值。
 * @returns 上游要的形状。
 */
function forwarded(outcome: unknown): unknown {
  if (outcome !== null && typeof outcome === "object" && Symbol.asyncIterator in outcome)
    return outcome;
  return asRemoteResult(outcome);
}

/**
 * 逐帧句柄（`follow` / `control`）：这类返回值是 async iterable，不能包成 `RemoteResult`。
 * @param value - 服务方法或 namespace 方法的返回值。
 * @returns 是不是逐帧面。
 */
function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  if (typeof value !== "object" || value === null) return false;
  return typeof Reflect.get(value, Symbol.asyncIterator) === "function";
}

/** 上游 `SessionRemotes` 的活实现。 */
export class LiveSessionRemotes implements SessionRemotes {
  /**
   * @param sessionRemoteOf - 取 `session` 组的客户端形态（装配期就有）。
   * @param commandRunnerOf - 取我们的 `CommandRunner` 契约服务（上游 `commands.execute` 映射到它）。
   * @param remoteOf - 取 `Remote` 面（`subagents` 这个 namespace 从这里来）。
   * @param connectionOf - 取连接面：上游 `RemoteStream` 用它跟连接代换代（没装就给单代）。
   */
  constructor(
    private readonly sessionRemoteOf: () => SessionEndpointClient,
    private readonly commandRunnerOf: () => CommandRunner,
    private readonly remoteOf: () => Remote,
    private readonly connectionOf: () => ClientConnection | undefined,
  ) {}

  /**
   * 上游 `ClientRemote` 的流面：**按上游 `RemoteStream` 的生命周期实现**。
   *
   * 上游的流消费方（`SessionEventStream`、`session/control`）传的是
   * `{ name, open, ended }` 并要求逐帧带 `generation`（换代时据它重发基线）；
   * 我们 `Remote.$stream` 的签名是另一个形状（`args` + 裸帧），转发过去只会拿到空流，
   * 于是 `session/follow` 永远停在 `loading`——事件窗口与投影都收不到帧。
   */
  get $stream(): SessionRemotes["$stream"] {
    return (<Item>(options: RemoteStreamOptions<Item>) =>
      new RemoteStream<Item>(
        { generation: this.connectionOf()?.generation ?? singleGeneration() },
        options,
      ));
  }

  /**
   * `session` 面：契约服务有的方法走契约服务（一元结果包成上游要的 `RemoteResult`），
   * 没有的回落到 `Remote.session` namespace。
   *
   * **流式方法原样转发**：契约的客户端形态也有 `follow` / `control`（逐帧句柄），包成 `RemoteResult`
   * 会把流拍平成 `{ ok, value }`——消费方随后拿到 `stream is not async iterable`。
   */
  get session(): SessionRemotes["session"] {
    const service = this.sessionRemoteOf();
    // target 是空对象：`get` / `has` 全被下面两个陷阱接住，不会被读。
    // 这层代理叫 `proxy`：内层读到的上游面才叫 `face`（两层不是一个东西，别用同一个名字）。
    const proxy: object = new Proxy({}, {
      get: (_target, property) => {
        const value: unknown = Reflect.get(service, property);
        if (typeof value === "function") {
          return (...args: never[]): unknown => {
            const result: unknown = value.apply(service, args);
            return isAsyncIterable(result) ? result : forwarded(result);
          };
        }
        const face = this.rawOf("session") ?? {};
        const streamed: unknown = Reflect.get(face, property);
        // 流式方法原样转发：帧（`snapshot` / `event` / `projection`）不能包 `RemoteResult`。
        if (typeof streamed !== "function") return streamed;
        return (...args: never[]): unknown => streamed.apply(face, args);
      },
      has: (_target, property) =>
        Reflect.has(service, property) || Reflect.has(this.rawOf("session") ?? {}, property),
    });
    // 锚是契约服务的一元方法（`ClientSessions` 构造后就拉目录用的那个）：它答得出，说明这一面接上了。
    if (!isForwardedFace<SessionRemotes["session"]>(proxy, "list")) {
      throw new Error(
        "remote.session 面没接上：契约服务缺 `list`——装配顺序或端点契约变了？",
      );
    }
    return proxy;
  }

  /**
   * `commands` 面：上游传**整行** `/permission danger-full-access`，我们的 `CommandRunner`
   * 要 `(sessionId, name, input)` 三段——在这一层用 `splitCommandLine` 拆开（规则与 `commandLineOf` 成对）。
   *
   * 结算值必须往下传：上游 `ui-permission-presets` 的 `submit` 只按 `ok` / `matched` 判断，
   * 把处理器的 `{ kind: 'error' }` 吞掉就等于"点了切换、什么都没变"。
   */
  get commands(): SessionRemotes["commands"] {
    const execute: SessionRemotes["commands"]["execute"] = async (agentId, line) => {
      // 拆名与拼回同一份规则（`splitCommandLine` / `commandLineOf`）：上游传整行，`CommandRunner`
      // 要「名字 + 输入」两段；wire 上又回到整行。规则漂了就是「名字里带斜杠」这类静默错。
      const { name, input } = splitCommandLine(line);
      try {
        const executed = await this.commandRunnerOf().run(agentId, name, input);
        // 命令被路由到了（注册表认得这个名字）就是 `matched`——处理器自己的失败走 `ok: false`。
        if (executed.result.kind === "error") {
          // 处理器的失败也走**上游那份失败面**（`gateway/internal` 的一行摘要）：自己拼一个同形对象
          // 就是两套类型（上游那支是 `RemoteError` 实例，`throw result.error` 还得能抛）。
          return carrierFailure("commands/execute", new Error(executed.result.text));
        }
        return { ok: true, value: { matched: true } };
      } catch (error) {
        return carrierFailure("commands/execute", error);
      }
    };
    return { execute };
  }

  /** `subagents` namespace（走 `Remote`）：每次读成员才解析（`$mount` 之前不读）。 */
  get subagents(): SessionRemotes["subagents"] {
    // 同上：外层是代理（`proxy`），内层读到的上游面是 `face`。
    const proxy: object = new Proxy({}, {
      get: (_target, property) => {
        const face = this.rawOf("subagents");
        if (face === undefined) {
          throw new Error(
            'remote.subagents is not mounted yet; await whenNamespace("subagents") first',
          );
        }
        const value: unknown = Reflect.get(face, property);
        if (typeof value !== "function") return value;
        return (...args: never[]): unknown => forwarded(value.apply(face, args));
      },
      has: (_target, property) => Reflect.has(this.rawOf("subagents") ?? {}, property),
    });
    // 锚是这一组的上行方法：`has` 陷阱只看真实 namespace 面认不认得这个名字（未挂载时是 false，不抛）。
    if (!isForwardedFace<SessionRemotes["subagents"]>(proxy, "prompt")) {
      throw new Error(
        "remote.subagents 面没接上：`$mount` 还没跑？先把这一组挂上再读它",
      );
    }
    return proxy;
  }

  /**
   * `Remote` 上的一个 namespace 原始面：`$mount` 之前读不到，给 `undefined`。
   * @param key - `session` / `subagents`。
   * @returns 当前面，或 `undefined`。
   */
  private rawOf(key: "session" | "subagents"): Record<string, unknown> | undefined {
    return namespaceOf(this.remoteOf(), key);
  }
}

/**
 * 把一次一元调用包成上游的 `RemoteResult`。
 *
 * 成功给 `{ ok: true, value }`；失败给 `{ ok: false, error }`，`error` 取抛出值的 `code`/`message`
 * （上游读 `result.error.code` 分流，例如 `workspaceAttachSessionId`）。
 * @param outcome - 调用返回的 Promise 或值。
 * @returns 上游形状的结果。
 */
async function asRemoteResult(
  outcome: unknown,
): Promise<{ ok: true; value: unknown } | { ok: false; error: { code: string; message: string } }> {
  try {
    const settled = await outcome;
    // 已经是 `RemoteResult` 就按它的两个分支**逐字段读出来**：测试替身与真机面在这里可能不一致
    // （真机给裸值、部分替身给 `{ok, value}`），包装器对两种都成立。读字段是判过再取的，不是断言。
    if (settled !== null && typeof settled === "object" && "ok" in settled) {
      if (Reflect.get(settled, "ok") === true) {
        return { ok: true, value: Reflect.get(settled, "value") };
      }
      const failure: unknown = Reflect.get(settled, "error");
      return { ok: false, error: failureOf(failure) };
    }
    return { ok: true, value: settled };
  } catch (error) {
    return { ok: false, error: failureOf(error) };
  }
}
