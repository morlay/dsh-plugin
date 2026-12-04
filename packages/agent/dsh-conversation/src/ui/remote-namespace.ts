// 上游 `Remote` 的 namespace 面：全包的「按名字取一条 face」只走这里。
//
// 为什么需要它：`Remote` 契约（`@morlay/zephyr-app` 的 `remote.contract.ts`）**故意不列 namespace**，
// 也不给按名字查的方法（那会退化成 service locator）：每个 namespace 由一条 `@RemoteContract` 各自成
// 契约，运行期才由 `RemoteDefault` 的 Proxy 按 `$mount` 登记的 descriptor 回落出来。静态面上没有这些
// 成员可写，读它只能经 `Reflect.get`。
//
// 收窄只到**松散形状**（`Record<string, unknown>`），不冒充具体 face：调用方按自己真正要的那几个成员
// 再收窄一次。`@morlay/zephyr-app` 内部有同一份读法（`src/client/remote/dynamic-face.ts` 的
// `remoteNamespaceOf`），但它没从任何出口导出来——出口面归 zephyr-app 那张票；它一旦导出，本文件删掉、
// 调用点换个名字即可。
import type { Remote } from "@morlay/zephyr-app/client";

/**
 * 上游 `Remote` 的一个 namespace 面（`remote.<name>`）。
 * @param remote - `Remote` 契约实例。
 * @param name - 上游 namespace 名（`session` / `commands` / `subagents` / `permissionPresets`…）。
 * @returns 成员名 → 成员；这一组还没 `$mount` 时 `undefined`。
 */
export function namespaceOf(remote: Remote, name: string): Record<string, unknown> | undefined {
  // namespace 是实例上的动态属性（Proxy 回落出来的），`Reflect.get` 是读它的正常入口。
  // 读出来的是 `unknown`：是不是「成员名 → 值」的表由 `isNamespaceFace` 判，不靠断言。
  const face: unknown = Reflect.get(remote, name);
  return isNamespaceFace(face) ? face : undefined;
}

/**
 * 运行期判一张 namespace 面：非空对象、且不是数组（数组没有「成员名 → 成员」的语义）。
 * @param value - `Reflect.get(remote, name)` 读到的值。
 * @returns 是不是一张 namespace 面。
 */
function isNamespaceFace(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 判一张 namespace 面答得出**调用方要用的那几个成员**。
 *
 * 面本身只有「成员名 → 值」的知识（动态回落出来的），调用方按自己读的方法收窄——但收窄要**判**：
 * 这些名字必须答得出函数。判不过说明这一组还没 `$mount`（或服务端版本不配对），调用方当场抛，
 * 别在 `undefined` 上调下去。
 * @param face - `namespaceOf` 给出的面（或 `undefined`）。
 * @param members - 调用方要用的成员名。
 * @returns 收窄结果（`face` 是 `false` 分支上的类型保持不变）。
 */
export function hasNamespaceMembers<T extends object>(
  face: Record<string, unknown> | undefined,
  members: readonly string[],
): face is T & Record<string, unknown> {
  return (
    face !== undefined &&
    members.every((name) => typeof Reflect.get(face, name) === "function")
  );
}
