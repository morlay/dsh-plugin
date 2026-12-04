// 上游 mux 的一颗 peer（`PeerScope`）在测试里的构造：**装配给的真 cordis 根**当 `ctx`，
// 上游 `brandString` 铸 `id`，身份取本机所有者（生产里只有这一个已声明的 `kind`）。
//
// 为什么不做成 `as never` 的字面量：`peer` 是上游分派第一行就要读的字段族
// （`signal` 判活、`principal` 判准入、`ctx` 挂连接期的注册）。少一个成员时字面量断言照样过，
// 报错点落到很远的地方（`reading 'signal'`）。
import { brandString } from "@deepseek-ai/dsh-brand";
import type { App } from "@morlay/zephyr";
import type { InvokeRemoteRequest } from "@morlay/zephyr-app";

/** 上游一次 Remote 调用所代表的 peer（`PeerScope`）。 */
export type Peer = InvokeRemoteRequest["peer"];

/**
 * 造一颗 peer。
 * @param app - 装配结果（拿它的真 cordis 根 ctx）。
 * @param options - 覆盖项：身份、是否允许转发事件流、取消信号。
 * @returns 上游要的 peer 面。
 */
export function peerOf(
  app: App,
  options: {
    readonly id?: string;
    readonly interactions?: "answer" | "none";
    readonly signal?: AbortSignal;
  } = {},
): Peer {
  return {
    id: brandString<Peer["id"]>(options.id ?? "spec"),
    ctx: app.ctx,
    principal: { kind: "owner" },
    signal: options.signal ?? new AbortController().signal,
    interactions: options.interactions ?? "answer",
    dispose: () => Promise.resolve(),
  };
}
