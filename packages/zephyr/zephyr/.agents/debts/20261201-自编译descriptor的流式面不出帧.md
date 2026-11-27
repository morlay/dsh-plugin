# `remoteDescriptorsOf(<Endpoint>)` 的流式面拿不到首帧

状态：未销账——修法与判据都清楚，代价超本轮；本轮只把线索收窄到「descriptor 少一个字段」。
位置：`packages/zephyr/zephyr-app/src/remote/decorators.ts` 的 `remoteDescriptorsOf`（descriptor 编译）与 `Remote.$mount` 出来的 `remote.<组>.<方法>()` 动态面。

**现象**

同一个流式方法：上游 `TYPERT_REMOTE` 挂载时正常出帧；换成本仓 `@RemoteGroup` 契约经 `remoteDescriptorsOf` 编译出的 descriptor 后，`remote.<组>.follow(signal)` 拿不到任何一帧（`mockTransport.openStream` 根本没被调用）。复现形状：纯 node + `mockTransport` + `ClientConnectionDefault(origin: http://127.0.0.1:1)` + `provideClientRemote()`。

**为什么这是能力缺陷**

`remoteDescriptorsOf` 是自研组挂载的唯一来源（上游 `TYPERT_REMOTE` 已按分层搬走，见[层能力清单](../../../zephyr-app/.agents/designs/20261124-层能力清单.md)）。自编译 descriptor 的流式面不工作，就等于所有自研组的 `mode: "stream"` 方法在客户端都拿不到帧。今天没炸是因为客户端那条链绕开了动态面：`LiveSessionRemotes`（`packages/agent/dsh-conversation/src/ui/remote-session.ts`）按上游 `RemoteStream` 的生命周期自己实现流面。

**本轮收窄到的线索**

上游 descriptor 契约（`vendor/deepseek-harness/packages/typert/protocol/src/types.ts` 的 `InvocationDescriptor`）里，流式方法的取消信号**不进 wire 参数**，而是声明成 `cancellation: { parameter: "signal" }`；host 侧按它 `args.push(signal)`（`packages/api/gateway/src/index.ts` 的 `prepareInvocation`）。我们的编译只做了「按 `handler.length - 1` 少算一个形参」，**没有产出 `cancellation`**——两边形状因此对不上。

**触发条件**

任何**只靠** `remoteDescriptorsOf` 挂载的组去调流式方法时（新增流式方法的组，或把现有流式方法统一改走这一条路）。

**销账条件**

Done when：有一条「自研组的流式方法经 `remote.<组>.<方法>()` 出首帧」的用例（`mockTransport` 的流端点表 + 断言首帧内容），且它绿；届时删除本文件。

**为什么现在不能改**

代价不在那一行 `cancellation`，在**判据**：客户端流面的调用形状（`remote.<组>.follow(signal)` 返回什么、`mockTransport` 的流端点键怎么注册）今天没有任何用例，先写夹具就要先定这套形状——那是客户端流面的一条设计，不是这条债的收尾动作。本轮（14 条债批量处置）付不起，留作下一轮的第一件。
