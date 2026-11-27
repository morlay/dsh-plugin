# `sessionEditor` 的五个产品动作跨两包：锚点换算在 session-rdb，派生在 dsh-conversation

状态：**已销账（2026-11-27）**——整层没了：`session-rdb` 的 `editor/`（`service.ts` / `plan.ts` / `derive.ts`）与 `sessionEditor/*` 六个端点全删，
锚点换算 + 派生 + 重放 + 归档一起住前端（`packages/agent-ex/session-rdb/src/ui/session-editor/session-editor.derive.ts` + `session-editor.store.ts`），
直接调上游 `session/create` · `fork` · `prompt` + `workspace/archiveSession`。下面保留的是**当时**的形状，供追溯。
位置（历史）：`packages/agent-ex/session-rdb/src/editor/`（`service.ts` + `plan.ts`）、`packages/agent/dsh-conversation/src/server/derive.ts`

**现象**

`edit` / `retry` / `reroll` / `recall` / `rewind` 的实现被切成两段：锚点换算（「用户点的那条消息 → fork 的 `atSeq`」）在 `session-rdb` 的 `plan.ts`，派生（`fork` + `followup` + `archiveSession`）在 `dsh-conversation` 的 `derive.ts`。读一个动作要在两个包之间跳。

**影响**

只影响读代码：`plan.ts` 已核实是**纯函数**（无 `inject`、无 `async`/`await`、无 `persistence`，输入是事件数组），理论上可以与派生同侧；端点契约仍在 `session-rdb`，所以「动作住哪个包」对消费方不可见。

**触发条件**

改这五个动作的语义之前（或会话域再拆包时）先做一次搬迁评估 —— 那时反正要动那些文件，搬迁的边际成本最低。

**销账条件**

Done when：`plan.ts` 与 `derive.ts` 同包，或同包内不再需要跨包才能拼出一个动作的完整链路。
搬迁时要一起带走：`editor-plan.spec`（26 条判据）、三个 plan 的导出面、`editor/service.ts` 里的调用点。

**不修的理由**

搬动不改变调用方可见行为，而代价是 `plan.ts`（约 320 行）与 26 条判据整块搬家 —— 收益（读代码少跳一个包）低于成本。
