# 上游 `session/fork` 不配平 `inbox`（前缀切点会留下没人领的待发输入）

状态：**未销账**——我们在扩展侧（`@morlay/session-rdb`）当消费方补了一次清理；上游没改。
位置：上游 `vendor/deepseek-harness/packages/api/session-controller/src/commands.ts` 的 `fork`（`seed = buildForkSeed(source.events, boundary)`）；折叠在 `vendor/deepseek-harness/packages/core/agent-loop/src/inbox.ts` 的 `inboxProjectionDefinition`。我们的绕法：`packages/agent-ex/session-rdb/src/ui/session-editor/session-editor.derive.ts` 的 `deps.dropPending`。

**现象**

任何按日志前缀切的派生，若切点落在「入队」与「领取」之间，子会话里会凭空多出一条**待发输入**：它显示在
QueueDock（输入框上方那条「待发送」），并在子会话下一次唤醒时**真的发给模型**。

**根因（上游侧）**

```
agent.ts:173  send() → inbox.splice(next-turn, ∞, 0, [msg])      入队在 turn/start 之前
agent.ts:332  session.append('turn/start')
agent.ts:290  preStep() → inbox.claim()                        领取在 turn/start 之后
fork.ts:21-29 buildForkSeed(prefix)                            只补轮内闭合（openTurnClosers），不碰 inbox
```

inbox 投影是日志的折叠，于是「只复制前缀」= 「继承入队、丢掉领取」。`commands.fork` 里**没有一行 inbox 代码**
（判据：`rg -n 'inbox' -B 4 -A 8 .../commands.ts` 的 fork 段零命中），是副作用而不是有意设计。

**影响面**

- 我们这条派生链：`atSeq = turnStartSeq - 1` 恰好是那条入队事件本身，所以**每次**编辑 / 重试都会中。
- 上游自己的分支入口（`TurnTailNodeView` 的 `onBranch`）切在 `turn/end` 上，通常恰好配平；但只要那一段里
  有一对没配平的 splice（队列在切点之后才被领取），同样会中。

**销账条件**

Done when：上游 `fork` 自己清掉子会话里**未被领取**的入队（在 seed 之后补一条取消 splice，等价于
`inbox.clear()`），或明确声明「派生继承待发输入」是设计并给出配平判据。届时删掉本仓的
`deps.dropPending` 一跳与它的四条判据（`session-editor.derive.spec.ts`、`session-editor.store.spec.dom.ts`、
`session-editor.recall.spec.dom.tsx` 的 inbox 那条）。

**给上游的最小改动（若要提）**

`commands.ts` 的 `fork` 在 `ctx.agents.create({...})` 之后补一次读改写：

```ts
const child = this.ctx.agents.get(childId);
if (child !== undefined && (child.inbox.nextTurn.length > 0 || child.inbox.nextStep.length > 0))
  child.inbox.clear();
```

判据用生产形状的日志（入队 / `turn/start` / 领取 / `user/message` / `turn/end`），切在入队那条上：
子会话的 inbox 折叠必须空且两侧配平。
