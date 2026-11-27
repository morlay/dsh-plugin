# 债：`locale` 面在重挂路径上会抛 boot-once（`own()` 覆盖不到）

状态：已知，**未修**。今天没有一行被重挂（开发期换树不 dispose fiber，见[HMR 那条债](../../zephyr/.agents/debts/20261126-HMR不触发行的onDispose.md)），所以走不到；一旦 per-agent 装配装一条 locale 行，第一次重挂就炸。

## 事实

贡献行的「登记即回滚」（`own()` + `onDispose`）覆盖 `applySlotDeclaration()` 里**返回撤销函数**的那几种：`installScope` / `provideRoot` / `register` / `registerFactory`。
`locale` 面不在里面：`Slots.installLocale(face): void` **不返回撤销函数**，它的撤销登记在 `SlotsDefault` **自己的** fiber 上（`slots.service.ts` 的 `installLocale`：`this.effect(() => { …; return () => … })`）。

于是一行被重挂时：

| 步骤               | 结果                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 挂载 locale 行     | locale 面装上，注册表里有它那几条                                                                                                                                                    |
| 卸载（fiber 收尾） | `own()` 记的那些逆序撤掉；**locale 面留着**（撤销归 `SlotsDefault` 的 fiber，不归这一行）                                                                                            |
| 同一行再挂一次     | `applySlotDeclaration()` 第一步就 `installLocale` → 抛 `locale face already installed (installLocale() is boot-once)`，这一行这次**一条都没装上**（先装 locale，抛在建任何东西之前） |

## 为什么这么写

上游 `SlotRegistry.installLocale` 就是 boot-once（一个应用一套字典），我们的 `Slots` 照搬；`SlotsDefault` 用 `this.effect` 收尾，语义上「locale 面跟应用的生死走」——在「一行只装一次」的世界里这是对的。

## 修法

① `Slots.installLocale` 改成返回 `() => void`（`SlotsDefault` 里现成有 undo：把 `this.effect` 的 disposable 返回出去）；
② `applySlotDeclaration` 把它的返回值也 push 进 `undo`。

两处都是就地一行。**要定的语义**是 boot-once 断言留不留：「第二条 locale 行」仍然该抛，「同一行重挂」不该抛——倾向是断言保留在「当前装着」这一层，撤销先置空，于是重挂不再撞。

## 判据

现状（不是期望）由 `src/client/renderer/__tests__/slot-own.spec.dom.ts` 的「locale 行的注册随卸载撤掉，但 locale 面留着 → 重挂抛 boot-once」咬着：它断言注册表那一条撤掉了、而第二挂被 boot-once 拒绝。
改好之后这条会变红，届时把它改成「重挂成功、`entries` 从 1 → 0 → 1、不抛」。
