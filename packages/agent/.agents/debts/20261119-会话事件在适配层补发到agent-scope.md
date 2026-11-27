# 会话事件在适配层补发到 agent scope（欠「包一层」的手续）

状态：未销账——补发这件事已经这么做了，上游没改，本层也没有别的出口。
位置：`packages/agent/dsh-agent-loop/src/agent-session-events.service.ts`，装配于
`packages/agent/dsh-agent-loop/src/agent-loop.provide.ts` 的 `provideAgentLoop()` 清单。

**现象**

上游 `RuntimeContextProjection` 把 `ctx.on('session/event', …)` 挂在 **agent scope** 上
（`vendor/deepseek-harness/packages/core/agent-loop/src/runtime-context.ts`，`agent.ts` 的 `this.ctx = this.scope.ctx`），
而 `session.append` 经会话存储实例的 ctx 派发 —— 本仓的 `provideSession()` 是根上的一行，于是事件只在根上流，
agent scope 一个都收不到；cordis 的事件只向上流，根上 emit 的到不了子 scope 的监听器。

**为什么是改行为**

上游那句「与上次相同就不发」（`retained`）因此在我们的装配里永远不成立：每个请求都往会话里追加一份完整的
`<system-reminder>` 快照。我们在根上收下事件再**定向**派发到该会话所属 agent 的 scope，让上游的判重生效 ——
于是**上游可观察的行为变了**（每个请求不再追加一条同样的快照）。这是 `AGENTS.md` ③ 所说的「改变上游行为」，
只能以「包一层」的形态存在，代价必须记在这里。

**现在的做法**

`AgentSessionEvents`：根上收 `session/event`，用上游 `scopeTarget` 的同一个过滤符号（`Symbol(cordis.filter)`）构造 carrier，
只放行「`scopeOf(hookCtx)` === 本 agent 的 scope key」的监听器再逐条调用（不 `agent.ctx.emit`——那会让根上的监听器再收一次，
变成双写）。机制的细节与三条判据在[设计 20261119-会话事件补发到agent-scope](../designs/20261119-会话事件补发到agent-scope.md)。

**销账条件**

Done when：上游把 `session/event` 发到 agent scope（或本仓的会话存储改 agent-scoped，上游自己就能收到）——
那时删掉 `provideAgentLoop()` 清单里的 `AgentSessionEvents` 一行、删掉这个服务与它在 `devpackages/devkit/src/audit/rules.ts`
的 `BRIDGES` 白名单条目，并把设计那份改成「已由上游提供」。

**不删的理由（现在）**

删掉它不会报错，但会立刻回到「每请求一条快照」：白烧 token，模型也分不清哪一份 `system-reminder` 是当前的。
上游没有别的挂点（`session/event` 的派发 ctx 是会话存储实例的），所以我们只能在这一层补。
