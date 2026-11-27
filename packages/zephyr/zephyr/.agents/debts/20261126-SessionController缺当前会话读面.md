# `SessionController` 契约缺「当前会话」读面

状态：未销账——等上游 `session-controller` 的 client 契约加上「当前 / 选中会话」读面。
位置：我们的 `SessionController`（`ISessions` 适配面）与上游 `ui-session` 的 scope adapter（`UiSession` 内部成员）。

**现象**

`ui-session` 的 scope adapter 要把 `current` 的 key 指到「当前会话」，而 `SessionController` 契约里 `mounted` / `active` / `current` / `select` **一个都没有**。于是只有「目录」没有「选中动作」的装配拿不到 selected：`scope('session').current.key` 恒 `undefined` → 右栏 `mounted` 空 → `[data-sidebar-right-panel]` 不渲染。

**影响**

真机路径不依赖它（右栏 panel 在真机上出现，说明生产装配走的是上游那条带选中的链路）；受影响的是「只装目录」的装配与夹具。

**触发条件**

出现真实消费方（框架层或别的域要读「当前会话」、或要「选中 / 切换会话」这个动作）时，先补契约再写消费代码。

**销账条件**

Done when：上游 `@deepseek-ai/dsh-client-session-controller` 的 client 契约出现「当前 / 选中会话」读面（`mounted` / `active` / `current` / `select` 之一），我们的适配面照它的成员名转发，且 `scope('session').current.key` 由它给出。

**为什么现在不能补**

**为测试给产品契约加成员是红线**（`sessionAdmin.observeState`、`RemoteTransportSource` 都被同一条否掉）：今天没有任何产品消费方要它，补上去只是给夹具开洞，而洞会被后来的人当成契约的一部分。

**替代验收（现状）**

- 右栏端到端判据降级为**装配级**：`packages/agent/dsh-conversation/src/ui/__tests__/rightbar-seats.spec.dom.tsx`（两个座位各 1 条 + 渲染期四类崩溃分别 0）；
- `[data-sidebar-right-panel]` 由**真机验收**（已确认出现）。
