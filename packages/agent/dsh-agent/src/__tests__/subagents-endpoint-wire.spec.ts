// `subagents` 组的**方法表面判据**：我们编译出的 descriptor 必须覆盖上游宿主那份 `@Remote` 方法，
// 且每个方法的 wire 形参名一致。
//
// 为什么要有：契约覆盖守卫（`SubagentsEndpointCovered`）守的是「列出来的成员签名对得上」——
// 上游**多一个** `@Remote` 时它一声不响（`Pick` 里没有那一项），症状是浏览器侧调到宿主时 404。
// `selectModelByUser` 就是这么漏掉的（上游 `index.ts:565`，我们只实现了 `prompt` 与 `interruptByUser`）。
// 所以表面靠**运行期枚举**上游的 `TYPERT.invocations` 来守：这是上游唯一的机器可读方法表。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { TYPERT as UPSTREAM_TYPERT } from "@deepseek-ai/dsh-subagent/typert";
import type { RemoteDescriptor } from "@morlay/zephyr-app/remote";
import { remoteDescriptorsOf } from "@morlay/zephyr-app/remote";
import { SubagentsEndpoint } from "@morlay/dsh-agent/endpoint";

/** 上游宿主贡献里一个方法的最小形状（`namespace` 用来只挑本组那几条）。 */
interface UpstreamInvocation {
  readonly namespace?: string;
  readonly method: string;
  readonly mode?: string;
  readonly parameters?: readonly { readonly name: string; readonly wire?: string }[];
}

/**
 * 读一个属性（外部形状的读口）。
 * @param holder - 任意值。
 * @param key - 键。
 * @returns 读到的值。
 */
function propertyOf(holder: unknown, key: PropertyKey): unknown {
  return typeof holder === "object" && holder !== null ? Reflect.get(holder, key) : undefined;
}

/**
 * 判据：值是不是上游方法表的一项（`method` 在：表里每项都是一条 wire 方法）。
 * @param value - 候选值。
 * @returns 是不是方法项。
 */
function isUpstreamInvocation(value: unknown): value is UpstreamInvocation {
  return typeof propertyOf(value, "method") === "string";
}

/**
 * 上游 `subagents` 组的 wire 方法表（`TYPERT.invocations` 里 `namespace === "subagents"` 的那几条）。
 * @returns 方法表。
 */
function upstreamMethods(): readonly UpstreamInvocation[] {
  const declared = propertyOf(UPSTREAM_TYPERT, "invocations");
  const all = Array.isArray(declared) ? declared.filter(isUpstreamInvocation) : [];
  return all.filter((invocation) => invocation.namespace === "subagents");
}

/**
 * 一组方法的形状签名（`方法名(形参名, …) [stream]`）。
 * @param method - 方法名。
 * @param parameters - wire 形参名。
 * @param streamed - 是不是流式。
 * @returns 签名。
 */
function signatureOf(method: string, parameters: readonly string[], streamed: boolean): string {
  return `${method}(${parameters.join(",")})${streamed ? " [stream]" : ""}`;
}

/** 我们契约编译出的签名。
 * @param descriptor - 契约类编译出的 descriptor。
 * @returns 签名。
 */
function ourSignatureOf(descriptor: RemoteDescriptor): string {
  return signatureOf(
    descriptor.method,
    descriptor.parameters.map((parameter) => parameter.name),
    descriptor.mode === "stream",
  );
}

/** 上游一条 invocation 的签名。
 * @param invocation - 上游方法项。
 * @returns 签名。
 */
function upstreamSignatureOf(invocation: UpstreamInvocation): string {
  return signatureOf(
    invocation.method,
    (invocation.parameters ?? []).map((parameter) => parameter.wire ?? parameter.name),
    invocation.mode === "stream",
  );
}

describe("subagents 组的方法表面覆盖上游 @Remote", () => {
  test("上游每个 @Remote 方法都在我们组里（少一个就是运行期 404）", () => {
    const ours = new Set(remoteDescriptorsOf(SubagentsEndpoint).descriptors.map((d) => d.method));
    const missing = upstreamMethods()
      .map((invocation) => invocation.method)
      .filter((method) => !ours.has(method));
    expect(missing, "上游有、我们这个组没有的方法").toEqual([]);
    // 上游一条都没读到就是判据自己失效了（组名或产物名漂了）。
    expect(upstreamMethods().length).toBeGreaterThan(0);
  });

  test("逐方法比：wire 形参名与流式标记都相同", () => {
    const ours = remoteDescriptorsOf(SubagentsEndpoint).descriptors.map(ourSignatureOf).sort();
    const upstream = upstreamMethods().map(upstreamSignatureOf).sort();
    expect(ours).toEqual(upstream);
  });
});
