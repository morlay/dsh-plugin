// 把一组 `@RemoteGroup` / `@Remote` 声明注册到 wire 上。
//
// 声明在类上（组名 + 方法名），注册在这里（一次调用），所以服务端不必手写
// `handlers.register("commands/list", …)` 这种字符串——名字只有一个 home：契约。
import { tokenMetaOf } from "@morlay/zephyr";
import type { RemoteHandlers } from "../api-gateway/remote-handlers.contract.ts";
import {
  remoteGroupNameOf,
  remoteMethodParametersOf,
  remoteMethodsOf,
  remoteStreamMethodsOf,
} from "./decorators.ts";

/**
 * 上游 gateway 的 **SRC 标记键**（字符串键，不是 symbol）。
 *
 * 照写自 `@deepseek-ai/dsh-typert-protocol/src/index.ts:234` 的模块私有常量：上游没导出它，
 * 而读口 `remoteMethods()` 读的就是这个键，所以只能逐字对齐。
 */
const kUpstreamRemoteMethods = "@deepseek-ai/dsh-typert-protocol/remote-methods";

/** 上游认得的 SRC 方法标记（`RemoteMethodMarker` 里我们会产出的那几个字段）。 */
interface UpstreamRemoteMethodMarker {
  readonly method: string;
  readonly mode?: "stream";
  readonly invocation: { readonly kind: "direct" };
}

/**
 * 把这一组翻译成上游 gateway 的 **SRC 标记**——dsh 形态里唯一会认领我们端点的路径。
 *
 * 两个标记（读口见 `dsh-api-gateway/src/index.ts` 的 `collectSrcClaims`/`resolveSrcDescriptor`）：
 * 1. 实例上的 `typertRemote = { service, serviceKey, namespace }`（字段名与取值口径对齐 `readBinding`，
 *    `service` 必须是实例本身、`serviceKey` 必须是 cordis 服务名）；
 * 2. 原型上的 `@deepseek-ai/dsh-typert-protocol/remote-methods` = `{ version: 1, methods }`。
 *
 * 只有标记、没有描述符：上游从**实现方法的形参名**推断 wire 参数（`srcDescriptor`），所以
 * 实现方法的形参名必须与契约声明的 wire 参数名一致（默认 `request`）。
 * @param instance - `@RemoteGroup` 的实现实例（已装配、已发布成 cordis 服务）。
 * @param namespace - 组名（wire 上的 `<组>`）。
 * @param streams - 流式方法名（标记里要带 `mode: "stream"`）。
 */
function markUpstreamSrc(instance: object, namespace: string, streams: ReadonlySet<string>): void {
  const serviceKey = tokenMetaOf(instance.constructor as object).name;
  Object.defineProperty(instance, "typertRemote", {
    value: Object.freeze({ service: instance, serviceKey, namespace }),
    configurable: true,
  });
  const methods: UpstreamRemoteMethodMarker[] = remoteMethodsOf(instance.constructor).map(
    (method) => ({
      method,
      ...(streams.has(method) ? { mode: "stream" as const } : {}),
      invocation: { kind: "direct" as const },
    }),
  );
  Object.defineProperty(Object.getPrototypeOf(instance) as object, kUpstreamRemoteMethods, {
    value: Object.freeze({ version: 1, methods: Object.freeze(methods) }),
    configurable: true,
  });
}

/** wire 的命名参数 → 方法实参：有 `request` 那一层就剥掉，否则整个 args 就是请求。 */
function requestOf(args: Readonly<Record<string, unknown>>): unknown {
  return (args as { request?: unknown }).request ?? args;
}

/**
 * 注册一个 `@RemoteGroup` 实例的全部方法（unary 走 `register`，`mode: "stream"` 走 `registerStream`）。
 * @param handlers - 宿主侧 handler 表。
 * @param instance - 带 `@RemoteGroup` 的实现实例（方法上标了 `@Remote`）。
 * @returns 撤销注册的函数。
 */
export function registerRemoteGroup(handlers: RemoteHandlers, instance: object): () => void {
  const group = remoteGroupNameOf(instance.constructor);
  if (group === undefined) {
    throw new Error(
      `${instance.constructor.name} 没有 @RemoteGroup：远程注册需要组名（契约上用 { name } 声明）。`,
    );
  }
  const streamMethods = new Set(remoteStreamMethodsOf(instance.constructor));
  // **认领面与执行面是两件事**：这里挂的是「上游 gateway 认得这一组」的标记（dsh 形态的唯一路径），
  // 下面的 `register` 是「我们自己的表」那条路（zephyr 形态的拦截器读它）。两条并存：
  // 标记只多认领，不多执行。
  markUpstreamSrc(instance, group, streamMethods);
  const declaredParameters = remoteMethodParametersOf(instance.constructor);
  const disposers = remoteMethodsOf(instance.constructor).map((method) => {
    // 动态成员读：方法名来自运行期元数据，`Reflect.get` 是它的正常入口（不经过类型断言）。
    const handler: unknown = Reflect.get(instance, method);
    if (typeof handler !== "function") {
      throw new Error(`${instance.constructor.name}.${method} 标了 @Remote 但没有实现`);
    }
    // 方法实参：契约上按 `parameters` 声明了命名参数的方法（`upload(agent, request)`、`execute(sessionId, line, …)`）
    // 按声明顺序**逐个取**——descriptor 的位置语义，只有这样它才拿得到整份 args 里的每一项。
    // **声明了就是位置语义，不管几个**：少一处就变成「单参方法收到 args 对象、双参方法收到两个值」这种
    // 两种形状并存（`commands/list` 与 `subagents/interruptByUser` 都踩过）。
    // 没声明 / 声明为空的走 `requestOf`（`{ request }` 剥一层，没有那一层就整个 args 当请求）。
    const names = declaredParameters[method];
    const argsOf = (args: Readonly<Record<string, unknown>>): readonly unknown[] =>
      names !== undefined && names.length > 0 ? names.map((name) => args[name]) : [requestOf(args)];
    const endpoint = `${group}/${method}`;
    if (streamMethods.has(method)) {
      // 流式方法的签名有两种（与上游一致）：`follow(request, signal)` 与 `control(signal)`。
      // 按**实参个数**分派，别一律塞 `(request, signal)`——后者会让 `control` 把请求对象当取消信号，
      // 报 `signal.addEventListener is not a function`。
      // 声明了 `parameters` 的走**位置语义**（与 unary 同一套 `argsOf`）：流式端点也可能是多形参
      // （`workspaceFiles/changes` 的 `(sessionId, path, signal)`、`userQuestions/attachWait` 的
      // `(agentId, callId, signal)`）。只按 `handler.length >= 2` 判会把整份 args 当请求塞进去。
      const declared = names !== undefined && names.length > 0;
      const takesSignalOnly = handler.length <= 1 && !declared;
      return handlers.registerStream(endpoint, (args, signal) =>
        (handler as (...params: unknown[]) => AsyncIterable<unknown>).call(
          instance,
          ...(takesSignalOnly ? [signal] : [...argsOf(args), signal]),
        ),
      );
    }
    return handlers.register(endpoint, async (args, signal) => {
      // unary：实参按 `argsOf` 展开（见上），返回值原样透传（裸值协议）。
      // **signal 也照位置语义追加**：上游方法的 unary 签名常是 `(request, signal)`（`session/fork`），
      // 不传时宿主实现里读 `signal.aborted` 会炸（`Cannot read properties of undefined (reading 'aborted')`）。
      // 判据：方法形参比 `argsOf` 多一个、且最后一个形参名是 `signal` -> 追加；否则不追加（我们的组多是 `(request)`）。
      const wantsSignal = handler.length > argsOf(args).length;
      return await (handler as (...params: unknown[]) => Promise<unknown>).call(
        instance,
        ...argsOf(args),
        ...(wantsSignal ? [signal] : []),
      );
    });
  });
  return () => {
    for (const dispose of disposers) dispose();
  };
}
