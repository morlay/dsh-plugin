# 债：`scopeRevision` 的通知没有一条行为级判据

状态：**已修，判据待补**（2026-11-26 记录；通知本身已在代码里）。

## 事实（`packages/zephyr/zephyr-app/src/client/renderer/slots.service.ts`）

`SlotsDefault` 用 `scopeRevision`（单调版本号）告诉上游渲染器「scope 集合变没变」：`installScope(scope, adapter)`
与它的撤销都调 `bumpScopeRevision()`——`this.scopeRevision += 1` 并逐个通知订阅者。所以「切会话不重渲染」这个症状
在代码上已经不成立。

**欠的是一条用例**：今天没有任何 spec 真的换过 adapter 去断言重渲染，行为只在 dev 手看过。

## 判据（**待补**，行为级）

> 装配一个读 `useSession` / `sessionId` 的组件（`session-maybe` scope）→ `installScope('session', adapterA)` → 断言渲染出 `s1`
> → 换 adapterB → 断言渲染出 `s2`。

**不要**给 `Slots` 契约加 `scopeRevisionSnapshot()` / `subscribeScopeRevision()`——那是为测试扩产品契约（已否决）。
上一版判据就是因为用了这两个不存在的方法而编译不过，已删除（不留红着的假判据）。

## 关联

同属「我们的 `Slots` 与上游渲染器的接缝契约」缺口，见[Slots 与上游渲染器的接缝契约](../../../zephyr-app/.agents/designs/20261126-Slots与上游渲染器的接缝契约.md)。
