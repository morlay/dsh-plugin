// remote 的两层语法糖（与上游 `remote.<group>.<method>` 的形态一一对应）：
//
//   @RemoteGroup({ name: "<组名>" })        abstract class GreeterEndpoint {   // 组（契约）
//     @Remote() abstract list(): …;                                          // 组里的方法
//   }
//   @RemoteGroup()                          class GreeterEndpointDefault extends GreeterEndpoint {  // 组（实现）
//     @Remote() list() { … }                                                 // 方法实现
//   }
//
// 契约写 `name`（组名 / 方法名），实现不写；组与方法的**名字都只在契约上**出现。
//
// descriptor 的字段名与类型借上游的声明：改字段我们跟着红，运行期零依赖（`import type`）。
import type {
  InvocationDescriptor,
  InvocationParameterDescriptor,
} from "@deepseek-ai/dsh-typert-protocol";
import { Injectable } from "@morlay/zephyr";

const kRemoteGroup = Symbol.for("zephyr.remote-group");
const kRemoteMethod = Symbol.for("zephyr.remote-method");
/** `mode: "stream"` 的方法名（注册时走 `registerStream`）。 */
const kRemoteStreamMethod = Symbol.for("zephyr.remote-stream-method");
/** `parameters` 声明：方法名 → wire 参数名列表。 */
const kRemoteMethodParameters = Symbol.for("zephyr.remote-method-parameters");

/** `@RemoteGroup` 的选项。 */
export interface RemoteGroupOptions {
  /** 上游实例上的组名（`remote.<name>`）。省略取类名。 */
  readonly name?: string;
}

/** `@Remote`（方法）的选项。 */
export interface RemoteMethodOptions {
  /** 组内的方法名。省略取方法名。 */
  readonly name?: string;
  /**
   * `"stream"` 表示这个方法逐帧产出（`workspace/follow`、`job/list` 这类）。
   *
   * 注册时走 `handlers.registerStream`（宿主逐帧写 `item`），unary 走 `handlers.register`。
   * 客户端形态的转发对两者同形：有 `face()` 走 `remote.<group>.<method>(…args)`，否则走 `remote.invoke('<组>/<方法>', …)`。
   */
  readonly mode?: "stream";

  /**
   * wire 上的**命名参数**名（位置对应契约方法的形参）。
   *
   * 省略时统一叫 `request`——那是宿主侧 `registerRemoteGroup` 的 `requestOf(args)` 读的键。
   * 只有「上游按位置传一个标量」的方法才需要另写（`commands/list` 上游是
   * `remote.commands.list(sessionId)`，wire 上就该是 `{ sessionId }` 而不是 `{ request: sessionId }`）。
   *
   * **多个名字**（`fileUploads/upload` 是 `(agent, request)`）在宿主侧也是按位置传参：
   * `registerRemoteGroup` 逐个取 `args[名字]` 当实参。单参数不用它——那种方法拿到的是整个 args
   * （或剥掉 `request` 那一层之后的对象），见 `register.ts` 的 `requestOf`。
   */
  readonly parameters?: readonly string[];
}

/** 组/方法的元数据。 */
interface GroupMeta {
  readonly options: RemoteGroupOptions;
}

/**
 * 挂着 remote 元数据的构造面：类（`Function`）+ 三个 symbol 键。
 *
 * 装饰器的 `target` / `target.constructor` 都是 `Function`：收窄到「带这三个键的类」是一次
 * 单断言（`Function` 是它的宽面），元数据读写因此不再各断一次。
 */
interface RemoteMetaCarrier extends Function {
  readonly [kRemoteMethod]?: readonly string[];
  readonly [kRemoteStreamMethod]?: readonly string[];
  readonly [kRemoteMethodParameters]?: Readonly<Record<string, readonly string[]>>;
}

/** 沿原型链收集 `@RemoteGroup` 元数据（实现类 → 契约类）。 */
function groupMetasOf(target: unknown): readonly { meta: GroupMeta; cls: unknown }[] {
  const found: { meta: GroupMeta; cls: unknown }[] = [];
  let current = target as { [kRemoteGroup]?: GroupMeta; prototype?: unknown } | null | undefined;
  while (typeof current === "function") {
    const meta = current[kRemoteGroup];
    if (meta !== undefined) found.push({ meta, cls: current });
    current = Object.getPrototypeOf(current) as typeof current;
  }
  return found;
}

/**
 * 组名（契约写、实现继承）。
 * @param cls - 组契约或实现类。
 * @returns 上游实例上的组名。
 */
export function remoteGroupNameOf(cls: unknown): string | undefined {
  const metas = groupMetasOf(cls);
  // 名字声明在**契约**上；实现类自己标 `@RemoteGroup()`（不写名字），所以沿链取第一个带 name 的。
  const named = metas.find(({ meta }) => meta.options.name !== undefined);
  if (named !== undefined) return named.meta.options.name;
  return (metas[metas.length - 1]?.cls as { name?: string } | undefined)?.name;
}

/**
 * 契约类的 wire 组名（`@RemoteGroup({ name })` 的实参）。
 *
 * 与 {@link remoteGroupNameOf} 的区别：那个返回 `string | undefined`（给「可选」的场景用），
 * 这个**取不到就抛**——deps 的键不能是空组名（`remoteNamespaceKey(undefined)` 会变成 `remote.`）。
 * 各域的 `xxxGroupName()` 就是它的一行包装（那些函数是契约文件对外的名字，保留）。
 * @param cls - 组契约类（或它的实例构造面）。
 * @returns wire 组名。
 * @throws 契约类漏了 `@RemoteGroup`：装配期就该发现，不能等到 deps 里出现 `remote.`。
 */
export function groupNameOf(cls: unknown): string {
  const group = remoteGroupNameOf(cls);
  if (group === undefined) {
    const name = (cls as { name?: string } | undefined)?.name ?? String(cls);
    throw new Error(`${name} 没有 @RemoteGroup：组名取不到`);
  }
  return group;
}

/**
 * 一组组内方法的声明（契约上每个 `@Remote()` 方法一条）。
 * @param cls - 组契约类。
 * @returns 方法名列表。
 */
export function remoteMethodsOf(cls: unknown): readonly string[] {
  // 沿原型链收集：名字声明在**契约**上，实现类是它的子类，注册时要按契约上的声明来。
  const collected: string[] = [];
  type WithMethods = { [kRemoteMethod]?: readonly string[] };
  let current = cls as (WithMethods & { prototype?: unknown }) | null | undefined;
  while (typeof current === "function") {
    const declared = (current as WithMethods)[kRemoteMethod];
    if (declared !== undefined) collected.push(...declared);
    current = Object.getPrototypeOf(current) as typeof current;
  }
  return [...new Set(collected)];
}

/**
 * 一组**流式**方法（`@RemoteMethod({ mode: "stream" })`）的名字。
 * @param cls - 组契约类。
 * @returns 流式方法名列表。
 */
export function remoteStreamMethodsOf(cls: unknown): readonly string[] {
  const collected: string[] = [];
  type WithStreams = { [kRemoteStreamMethod]?: readonly string[] };
  let current = cls as (WithStreams & { prototype?: unknown }) | null | undefined;
  while (typeof current === "function") {
    const declared = (current as WithStreams)[kRemoteStreamMethod];
    if (declared !== undefined) collected.push(...declared);
    current = Object.getPrototypeOf(current) as typeof current;
  }
  return [...new Set(collected)];
}

/**
 * `$mount` 吃的一份 descriptor：**上游形状**（`InvocationDescriptor` 的子集 + 我们的两个约定字段）。
 *
 * 形状对齐 `@deepseek-ai/dsh-typert-protocol` 的 `InvocationDescriptor`
 * （`vendor/deepseek-harness/packages/typert/protocol/src/types.ts:389`）：`id` / `service` / `namespace` /
 * `method` / `invocation` / `parameters[].wire+source+codec` / `result`。这样同一份 descriptor
 * **两边都能挂**（我们的 `RemoteDefault.$mount` 与上游 `ClientRemoteService.$mount`）。
 *
 * `codec` 是**直通占位**（`{ mode: 'strict' }`）：上游挂载期只读 `mode`，调用期不碰参数 codec——
 * `prepareInvocation` 只把位置参数映射成 `args[wire]` 发 JSON，`result.decode` 是可选。
 * 我们 wire 上本来就是 JSON 命名参数，没有 encode/decode 要做。证据见
 * `src/__tests__/remote-descriptor-portability.spec.ts`。
 */
/**
 * 直通 codec：上游**挂载期只读 `mode`**，调用期完全不碰它（证据见 portability 判据）。
 *
 * 类型上不等于上游的 `TypertCodec`（strict 分支还要 `typeSymbol` 与 `create()`——那是 typert 生成器
 * 产出的真解析器）。我们不生成解析器：wire 上本来就是 JSON 命名参数，没有 encode/decode 要做。
 * 所以这里**显式命名**这一格的不一致，而不是编一个假 `create()` 去凑上游类型。
 */
export interface PassThroughCodec {
  readonly mode: "strict";
}

/**
 * `$mount` 吃的一份 descriptor：上游 `InvocationDescriptor` 的**字段子集**（`Pick`）+ 我们的直通 codec。
 *
 * 类型链接的意义：上游改了 `id` / `service` / `namespace` / `method` / `mode` 的字段名或类型，我们这里跟着红，
 * 不用靠人记得去看。codec 那一格故意用 {@link PassThroughCodec}（见上）。
 */
export type RemoteDescriptor = Pick<
  InvocationDescriptor,
  "id" | "service" | "namespace" | "method" | "mode"
> & {
  /** 接收者选择方式：我们的组都是直调（没有 Context 投影）。 */
  readonly invocation: { readonly kind: "direct" };

  /** wire 的命名参数声明：`faceOf` 按 `wire` 把位置实参映射成命名参数。 */
  readonly parameters: readonly (Pick<InvocationParameterDescriptor, "name" | "wire" | "source"> & {
    /** 直通占位（见 {@link PassThroughCodec}）。 */
    readonly codec: PassThroughCodec;
  })[];

  /** 结果的边界 codec：同样是直通占位。 */
  readonly result: PassThroughCodec;
};

/**
 * 把一份 `@RemoteGroup` 契约编译成 `$mount` 要的 descriptors（**上游形状**，两边都能挂）。
 *
 * 我们自己声明的组（`commands` 这类）不在上游 `TYPERT_REMOTE` 里，客户端因此没有
 * `remote.<namespace>` 那一面；这份产出就是补上它的那一环，与宿主侧的 `registerRemoteGroup`
 * 成对（同一份声明，两个方向）。
 *
 * 参数名统一叫 `request`：宿主侧 `registerRemoteGroup` 的 `requestOf(args)` 读的就是 `args.request`，
 * 两边是同一个约定。流式方法的最后一个形参是取消信号，不进 wire 参数。
 * @param cls - 组契约类。
 * @returns `$mount` 的入参。
 */
export function remoteDescriptorsOf(cls: unknown): { descriptors: readonly RemoteDescriptor[] } {
  const namespace = remoteGroupNameOf(cls);
  if (namespace === undefined) {
    throw new Error(
      `${String((cls as { name?: string }).name)} 没有 @RemoteGroup：无法编译 remote descriptors`,
    );
  }
  const streams = new Set(remoteStreamMethodsOf(cls));
  const declaredParameters = remoteMethodParametersOf(cls);
  const prototype = (cls as { prototype?: Record<string, unknown> }).prototype ?? {};
  const descriptors = remoteMethodsOf(cls).map((method): RemoteDescriptor => {
    const streamed = streams.has(method);
    const handler = prototype[method];
    // 参数名：契约上显式声明优先；否则按形参个数全叫 `request`（宿主 `requestOf(args)` 的约定）。
    const explicit = declaredParameters[method];
    const arity =
      typeof handler === "function" ? Math.max(handler.length - (streamed ? 1 : 0), 1) : 1;
    const names = explicit ?? Array.from({ length: arity }, () => "request");
    return {
      id: `${namespace}/${method}`,
      service: namespace,
      namespace,
      method,
      ...(streamed ? { mode: "stream" as const } : {}),
      invocation: { kind: "direct" as const },
      parameters: names.map((name) => ({
        name,
        wire: name,
        source: "json" as const,
        codec: { mode: "strict" as const },
      })),
      result: { mode: "strict" as const },
    };
  });
  return { descriptors };
}

/** 组装饰器：契约只标元数据；实现把上游那一组面暴露成自己的方法。 */
export function RemoteGroup(options: RemoteGroupOptions = {}): ClassDecorator {
  return (target) => {
    Object.defineProperty(target, kRemoteGroup, {
      value: { options } satisfies GroupMeta,
      configurable: true,
    });
    Injectable()(target);
    // 组里声明过的每个方法：本类没实现时生成转发（调用时走上游那一组面
    // `remote.<group>.<method>(...)`）。契约类因此可以直接当客户端用。
    for (const name of remoteMethodsOf(target)) {
      defineForwarder(target, name);
    }
  };
}

/**
 * 方法装饰器：标记「这个方法是 remote 组里的一个方法」。
 *
 * 契约上它只是登记名字；实现上由 `@RemoteGroup` 统一生成转发（不用手写）。
 * @param options - `name`：上游那一组里叫什么（省略取方法名）。
 * @returns 方法装饰器。
 */
export function Remote(options: RemoteMethodOptions = {}): MethodDecorator {
  return (target, propertyKey) => {
    const ctor = target.constructor as RemoteMetaCarrier;
    const name = options.name ?? String(propertyKey);
    Object.defineProperty(ctor, kRemoteMethod, {
      value: [...(ctor[kRemoteMethod] ?? []), name],
      configurable: true,
    });
    if (options.mode === "stream") {
      Object.defineProperty(ctor, kRemoteStreamMethod, {
        value: [...(ctor[kRemoteStreamMethod] ?? []), name],
        configurable: true,
      });
    }
    if (options.parameters !== undefined) {
      Object.defineProperty(ctor, kRemoteMethodParameters, {
        value: { ...ctor[kRemoteMethodParameters], [name]: options.parameters },
        configurable: true,
      });
    }
  };
}

/**
 * 一组方法各自的 wire 参数名（`@RemoteMethod({ parameters: [...] })` 声明的那些）。
 * @param cls - 组契约类。
 * @returns 方法名 → 参数名列表。
 */
export function remoteMethodParametersOf(
  cls: unknown,
): Readonly<Record<string, readonly string[]>> {
  const collected: Record<string, readonly string[]> = {};
  type WithParameters = { [kRemoteMethodParameters]?: Readonly<Record<string, readonly string[]>> };
  let current = cls as (WithParameters & { prototype?: unknown }) | null | undefined;
  while (typeof current === "function") {
    Object.assign(collected, (current as WithParameters)[kRemoteMethodParameters] ?? {});
    current = Object.getPrototypeOf(current) as typeof current;
  }
  return collected;
}

/**
 * 在实现类上定义方法转发：走 `remote.invoke('<group>/<method>', args)`。
 *
 * 参数形状与宿主侧 `registerRemoteGroup` 的 `requestOf(args)` 对称——契约方法的第一个形参就是
 * 请求（`{ request }`），无参方法给空对象。
 *
 * **不走 `remote.<group>`**：那个面只对 `$mount` 过的上游 namespace 存在，我们自己声明的组
 * （`commands`）不在上游 `TYPERT_REMOTE` 里，读到的永远是 `undefined`。
 */
function defineForwarder(ctor: Function, method: string): void {
  // 装饰器给的是**构造面**：原型要从静态面取（`Function.prototype` 的静态类型是 `any`，这里收窄一次）。
  const proto = (ctor as { prototype: Record<string, unknown> }).prototype;
  if (Object.getOwnPropertyDescriptor(proto, method)?.value !== undefined) return;
  Object.defineProperty(proto, method, {
    value: function forwarded(
      this: {
        /** 子类可覆盖：`$mount` 之后的调用面（按 descriptor 拼命名参数、包 `RemoteResult`、给流句柄）。 */
        face?: () => Record<PropertyKey, unknown> | undefined;
        /** 传输：我们的组一律走它（`Remote` 只服务上游组的注册表与流式面）。 */
        transport?: {
          invoke(endpoint: string, payload: object): Promise<unknown>;
        };
      },
      ...args: never[]
    ): unknown {
      // **先走 `face()`**：它拿的是 `$mount` 之后那一面，命名参数 / `RemoteResult` 封装 / 流句柄都在那儿。
      // 只在子类没提供 `face()` 时才回落到 unary `invoke`——否则每个多参/流式的组都得手写十几个
      // 一模一样的 `return await this.face().<方法>(...args)`。
      if (typeof this.face === "function") {
        // **不回落**：`face()` 抛「还没挂载」时那个错就该抛出去（调用方等的是 rejection），
        // 回落到 unary `invoke` 只会变成 `this.remote.x is not a function` —— 错得更远。
        const face = this.face();
        const impl = face?.[method];
        if (typeof impl !== "function") {
          throw new Error(`remote.<组名>.${method} 不在调用面上：契约与 descriptor 不一致`);
        }
        return (impl as (...params: never[]) => unknown).apply(face, args);
      }
      const group = remoteGroupNameOf(this.constructor);
      const transport = this.transport;
      // 没有传输（离线 / 精简装配）时返回 `undefined`：调用方按空态处理。
      if (group === undefined || transport === undefined) return undefined;
      const wireArgs = args.length === 0 ? {} : { request: args[0] };
      // wire 载荷与上游同形（`{ args }`）：传输两套装配里都由我们提供，语义一致。
      return transport.invoke(`${group}/${method}`, { args: wireArgs });
    },
    configurable: true,
    writable: true,
  });
}

/**
 * 客户端形态：一个「只消费、不实现」的契约实例。
 *
 * ```ts
 * @RemoteClient()
 * export class CommandEndpointClient extends CommandEndpoint {}
 * ```
 *
 * 消费端类自己声明两个字段：`transport`（转发走它）与 `remote`（只有自定义 `face()`/上游组才需要）。
 * `inject()` 是「构造期登记」，所以字段必须在实例构造时存在，不能等到方法调用时再取。
 *
 * 实现上返回一个包了一层的子类（legacy 装饰器允许替换构造函数）：外层只多一个 `remote` 字段，
 * 原型链仍指向契约，`remoteGroupNameOf` / `remoteMethodsOf` 照常沿链找到组名与方法名。
 * @returns 类装饰器。
 */

/**
 * 客户端形态：一个「只消费、不实现」的契约实例。
 *
 * ```ts
 * @RemoteClient()
 * export class CommandEndpointClient extends CommandEndpoint {}
 * ```
 *
 * 与 `@RemoteGroup()` 的分工：那个标在**服务端**（契约与宿主实现），负责组名与 wire 注册；
 * 这个标在**消费端**，只做两件事——把类注册成 provider（`Injectable`）、给契约里声明的每个方法生成
 * 转发（`this.remote` 来自契约继承的 `RemoteClientBase`；有 `face()` 用它，否则回落 unary `invoke`）。
 * 组名从契约上继承，这里不写。
 * @returns 类装饰器。
 */
export function RemoteClient(): ClassDecorator {
  return (target) => {
    Injectable()(target);
    for (const name of remoteMethodsOf(target)) {
      defineForwarder(target, name);
    }
  };
}
