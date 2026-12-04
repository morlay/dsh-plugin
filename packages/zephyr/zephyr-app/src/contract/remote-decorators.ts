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
import { classNameOf, isObjectLike, isRecord, propertyOf } from "./shape.ts";

const kRemoteGroup = Symbol.for("zephyr.remote-group");
const kRemoteMethod = Symbol.for("zephyr.remote-method");
/** `mode: "stream"` 的方法名（注册时走 `registerStream`）。 */
const kRemoteStreamMethod = Symbol.for("zephyr.remote-stream-method");
/** `parameters` 声明：方法名 → wire 参数名列表。 */
const kRemoteMethodParameters = Symbol.for("zephyr.remote-method-parameters");

/**
 * 「这个类**自己**写了 `@RemoteGroup`」的标记（键是 `Symbol.for`，跨包同一份）。
 *
 * 读法是 `getOwnPropertyDescriptor`（**只看本类**，不沿原型链）：`@RemoteClient()` 的消费形态
 * `extends` 契约、于是会继承契约上的标记，但它自己没写 `@RemoteGroup`——那不是宿主实现。
 * 装载入口（`api-remotes/remote-groups.service.ts`）就按这一条把宿主实例从已装配的服务面里挑出来。
 */
export const kRemoteGroupHost = Symbol.for("zephyr.remote-group-host");

/**
 * 一份 `$mount` 能吃的绑定（组声明里 `TypertRemote` / `loadTypertRemote` 的值类型）。
 *
 * 这是**宽面**：上游 typert 产物（`TYPERT_REMOTE`，多一个 `package`）与
 * {@link remoteDescriptorsOf} 的产物填同一个槽位，两者的共有点只有「一张 `descriptors` 表」。
 * 框架不解释表里的内容——那是 `$mount` 的事，所以元素是 `unknown`。
 *
 * **类型名与选项名不同，是有意的**：选项名说的是「这份东西是什么」（上游 typert 的 remote 产物，
 * 见 {@link RemoteGroupOptions.TypertRemote}），类型名说的是「它在这一层扮演什么」（一份能交给
 * `$mount` 的绑定）。改名成 `TypertRemote` 会让「类型」与「装饰器选项」重名，读的人分不清
 * 是在说形状还是在说位置。
 */
export interface RemoteGroupContribution {
  /** 这一组的方法描述表（`$mount` 逐条登记）。 */
  readonly descriptors: readonly unknown[];
}

/** `@RemoteGroup` 的选项。 */
export interface RemoteGroupOptions {
  /** 上游实例上的组名（`remote.<name>`）。省略取类名。 */
  readonly name?: string;

  /**
   * 这一组的 **typert remote 产物**（**静态引用**）：上游 `TYPERT_REMOTE`，或我们
   * {@link remoteDescriptorsOf} 编出来的同一形状。
   *
   * 叫什么：它承载的就是 typert 的 remote 面——上游 codegen 把它写作 `TYPERT_REMOTE`，我们的编译器
   * 产出同形状的一份。叫 `descriptor` 会让人以为是「别的东西的描述符」（`RemoteDescriptor` 那个多值令牌
   * 已经退场，见设计记录「结论 3」），而这个名字直接说清它是**谁**的产物。
   *
   * 与 {@link RemoteGroupOptions.loadTypertRemote} 是**同一件东西的两种拿法**：能静态引用就给这个
   * （依赖显性、可静态分析），确实需要延迟才给那个。两个都给时**以这里为准**。
   */
  readonly TypertRemote?: RemoteGroupContribution | undefined;

  /**
   * 同一份 typert remote 产物的**惰性通道**（`() => import("@deepseek-ai/<pkg>/remote")`）。
   *
   * 为什么它是函数而不是说明符字符串：从**框架包**的位置解析业务包的上游说明符会
   * `ERR_MODULE_NOT_FOUND`——「谁能解析它，谁提供 import」。
   * @returns 这一组的绑定（模块形态也行：`default` 那一层由装载入口剥）。
   */
  readonly loadTypertRemote?: (() => Promise<unknown>) | undefined;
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
 * 一份 `@RemoteGroup` 元数据的形状判据（`{ options: { name? } }`）。
 * @param value - 反射读到的值。
 * @returns 是不是组声明。
 */
function isGroupMeta(value: unknown): value is GroupMeta {
  if (!isRecord(value)) return false;
  const options = value["options"];
  if (!isRecord(options)) return false;
  const name = options["name"];
  return name === undefined || typeof name === "string";
}

/**
 * 一串方法名（`@Remote` / `@RemoteMethod({ mode: "stream" })` 登记的就是它）。
 * @param value - 反射读到的值。
 * @returns 是不是方法名数组。
 */
function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

/**
 * 沿构造面原型链收集某一类 symbol 键上的**方法名列表**（每个类上最多一条）。
 *
 * 装饰器的目标类型是 `unknown` / `Function`：走链只看「是不是函数」，值按 {@link isStringList} 判，
 * 所以不需要把目标断言成「带那几个 symbol 键的类」。
 * @param cls - 组契约或实现类。
 * @param key - 元数据键。
 * @returns 每个类上声明的那一份（按实现类 → 契约类的顺序）。
 */
function metadataListsOf(cls: unknown, key: PropertyKey): readonly (readonly string[])[] {
  const lists: (readonly string[])[] = [];
  let current: unknown = cls;
  while (typeof current === "function") {
    const declared = propertyOf(current, key);
    if (isStringList(declared)) lists.push(declared);
    current = Object.getPrototypeOf(current);
  }
  return lists;
}

/** 沿原型链收集 `@RemoteGroup` 元数据（实现类 → 契约类）。 */
function groupMetasOf(target: unknown): readonly { meta: GroupMeta; cls: unknown }[] {
  const found: { meta: GroupMeta; cls: unknown }[] = [];
  let current: unknown = target;
  while (typeof current === "function") {
    const meta = propertyOf(current, kRemoteGroup);
    if (isGroupMeta(meta)) found.push({ meta, cls: current });
    current = Object.getPrototypeOf(current);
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
  // 退路：最上一层（契约类）的类名；取不到类名就当没声明（与原来 `?.name` 同口径）。
  const name = classNameOf(metas[metas.length - 1]?.cls);
  return name === "" ? undefined : name;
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
    const name = classNameOf(cls) || String(cls);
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
  const collected = metadataListsOf(cls, kRemoteMethod).flat();
  return [...new Set(collected)];
}

/**
 * 一组**流式**方法（`@RemoteMethod({ mode: "stream" })`）的名字。
 * @param cls - 组契约类。
 * @returns 流式方法名列表。
 */
export function remoteStreamMethodsOf(cls: unknown): readonly string[] {
  const collected = metadataListsOf(cls, kRemoteStreamMethod).flat();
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
    throw new Error(`${classNameOf(cls)} 没有 @RemoteGroup：无法编译 remote descriptors`);
  }
  const streams = new Set(remoteStreamMethodsOf(cls));
  const declaredParameters = remoteMethodParametersOf(cls);
  const prototypeFace = propertyOf(cls, "prototype");
  const prototype = isRecord(prototypeFace) ? prototypeFace : {};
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

/**
 * 一个类上**自己**写的 `@RemoteGroup` 选项（不沿原型链：契约与实现各写各的那一份）。
 * @param cls - 组契约或实现类。
 * @returns 选项，或 `undefined`（本类没标 `@RemoteGroup`）。
 */
export function remoteGroupOptionsOf(cls: unknown): RemoteGroupOptions | undefined {
  const meta = isObjectLike(cls) ? Object.getOwnPropertyDescriptor(cls, kRemoteGroup)?.value : undefined;
  return isGroupMeta(meta) ? meta.options : undefined;
}

/** 一个类（沿原型链）声明的**绑定来源**（{@link remoteGroupBindingOf} 的产物）。 */
export interface RemoteGroupBinding {
  /** 静态引用的那一份（{@link RemoteGroupOptions.TypertRemote}）；没给就是 `undefined`。 */
  readonly TypertRemote?: RemoteGroupContribution;
  /** 惰性通道（{@link RemoteGroupOptions.loadTypertRemote}）；没给就是 `undefined`。 */
  readonly loadTypertRemote?: () => Promise<unknown>;
}

/**
 * 一个类（沿原型链）声明的**绑定来源**：`TypertRemote` 与 `loadTypertRemote` 各自第一个写明的值。
 *
 * 沿链取而不是只看本类：设计里它声明在**契约**上（两端共用一份），宿主实现类往往只写
 * `@RemoteGroup()`——读取方（装载入口）要能从那一个 `@RemoteGroup` 上读完组名与绑定。
 * @param cls - 组契约或实现类。
 * @returns 两项都取不到时 `undefined`。
 */
export function remoteGroupBindingOf(cls: unknown): RemoteGroupBinding | undefined {
  let staticBinding: RemoteGroupContribution | undefined;
  let lazyBinding: (() => Promise<unknown>) | undefined;
  let current: unknown = cls;
  while (
    typeof current === "function" &&
    (staticBinding === undefined || lazyBinding === undefined)
  ) {
    const options = remoteGroupOptionsOf(current);
    staticBinding ??= options?.TypertRemote;
    lazyBinding ??= options?.loadTypertRemote;
    current = Object.getPrototypeOf(current);
  }
  if (staticBinding === undefined && lazyBinding === undefined) return undefined;
  return {
    ...(staticBinding === undefined ? {} : { TypertRemote: staticBinding }),
    ...(lazyBinding === undefined ? {} : { loadTypertRemote: lazyBinding }),
  };
}

/**
 * 这个类是不是 `@RemoteGroup` 的**宿主实现**（自己标了 `@RemoteGroup`，而不是继承契约那份标记）。
 *
 * 判据是 {@link kRemoteGroupHost} 的**自有**属性：`@RemoteClient()` 的消费形态 `extends` 契约、
 * 会继承契约上的标记，但它不是宿主。
 * @param cls - 任意类（实例的构造面也行）。
 * @returns 是宿主实现时为 `true`。
 */
export function isRemoteGroupHost(cls: unknown): boolean {
  return isObjectLike(cls) && Object.getOwnPropertyDescriptor(cls, kRemoteGroupHost) !== undefined;
}

/** 组装饰器：契约只标元数据；实现把上游那一组面暴露成自己的方法。 */
export function RemoteGroup(options: RemoteGroupOptions = {}): ClassDecorator {
  return (target) => {
    Object.defineProperty(target, kRemoteGroup, {
      value: { options } satisfies GroupMeta,
      configurable: true,
    });
    // **自有**标记：装载入口靠它把宿主实例从已装配的服务面里挑出来（消费形态不写这个装饰器，不带上）。
    Object.defineProperty(target, kRemoteGroupHost, { value: true, configurable: true });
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
    const ctor = target.constructor;
    const name = options.name ?? String(propertyKey);
    // 读「最近那一份」（含继承来的）再追加：与装饰顺序一致，不会把祖先的名字重复写进来。
    const declared = propertyOf(ctor, kRemoteMethod);
    const declaredStreams = propertyOf(ctor, kRemoteStreamMethod);
    Object.defineProperty(ctor, kRemoteMethod, {
      value: [...(isStringList(declared) ? declared : []), name],
      configurable: true,
    });
    if (options.mode === "stream") {
      Object.defineProperty(ctor, kRemoteStreamMethod, {
        value: [...(isStringList(declaredStreams) ? declaredStreams : []), name],
        configurable: true,
      });
    }
    if (options.parameters !== undefined) {
      const declaredTable = propertyOf(ctor, kRemoteMethodParameters);
      Object.defineProperty(ctor, kRemoteMethodParameters, {
        value: {
          ...(isParameterTable(declaredTable) ? declaredTable : {}),
          [name]: options.parameters,
        },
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
  let current: unknown = cls;
  while (typeof current === "function") {
    const table = propertyOf(current, kRemoteMethodParameters);
    if (isParameterTable(table)) Object.assign(collected, table);
    current = Object.getPrototypeOf(current);
  }
  return collected;
}

/**
 * 「方法名 → wire 参数名」表的形状判据（每个值都是字符串数组）。
 * @param value - 反射读到的值。
 * @returns 是不是参数名表。
 */
function isParameterTable(value: unknown): value is Readonly<Record<string, readonly string[]>> {
  return isRecord(value) && Object.values(value).every((list) => isStringList(list));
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
  // 装饰器给的是**构造面**：原型从静态面读，并判一次它是不是对象（`Function.prototype` 的静态类型是 `any`）。
  const proto = propertyOf(ctor, "prototype");
  if (!isObjectLike(proto)) return;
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
        return Reflect.apply(impl, face, args);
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
