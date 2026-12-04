# 上游「服务无成员、能力走 Slot props」的模式，契约面表达不了

状态：待处理——需要设计决定（甲/乙/丙 三选一），当前按「甲：空令牌」实现但未成文
位置：`devpackages/contract-generator/src/project.ts` 的成员投影 · `packages/agent/*/src/contract/*.contract.ts` 的空契约

## 现象

上游有相当一批服务，`Context` 里挂的类型**自身没有公开成员**，能力是通过 `provideRoot` 发布的
`GlobalStandardProps` / `keyedHooks`。契约面按「投影 `Context` 类型的成员」生成，于是得到空令牌。

实例（`@deepseek-ai/dsh-client-ui-responsive`）：

```ts
// src/client/index.ts:12  —— 上游自己的注释写着 The service has no public members.
declare module '@deepseek-ai/cordis' {
  interface Context {
    uiResponsive: UiResponsiveService
  }
}

// 真实能力在这里：
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface GlobalStandardProps {
    useMediaQuery: (query: string) => boolean
    useMobile: () => boolean
  }
}
```

生成物是 `export abstract class UiResponsive {}`——**字面上正确**（上游确实没有成员），
**语义上不完整**（消费方真正会用的那两个接口不在契约面上）。

## 为什么现在不解决

这不是生成器 bug，是**设计没定**：三种表达方式各有代价，需要人拍板。

| 方案 | 做法 | 代价 |
| --- | --- | --- |
| 甲 | 不表达，保持空令牌 | 空令牌的语义是「注入用，保证装配顺序」，不是能力面。语义正确但要成文，否则下一个人以为是 bug |
| 乙 | 把 `GlobalStandardProps` 里该服务发布的那几个 props 也投影进契约 | 那几项**运行期不在服务实例上**，投影进 `abstract class` 是骗人——类型说有 `useMediaQuery()`，调用时 `undefined is not a function` |
| 丙 | 用 `InjectionToken` 表达（像 `typeof 值` 那样） | 明文说「这是注入令牌不是能力面」，但 `InjectionToken` 语义是「值」，而这个挂的是服务对象 |

## 影响面

空契约共 5 个，其中 2 个是这一类（上游自身无成员）：

```
dsh-client-ui-responsive#uiResponsive   UiResponsiveService 只有 static inject + constructor
dsh-agent-loop#configuredAgentIdentities  ConfiguredAgentIdentities 是 extends Readonly<Record<...>> 的别名
```

另 2 个是真跨包（`uiSession` 的父接口在包外、`launcherSessionQueryPath` 是内联类型），1 个待查。

## 销账条件

1. 定下甲/乙/丙之一，并写进 `.agents/standards/how-to-write.md` 的契约面一节；
2. 生成器按定案实现（甲要写注释说明空令牌的理由；乙要给「运行期在哪」的说明；丙要加第四支渲染器）；
3. 现有 2 个空契约按定案重生成，且 `contract` 面的注释能让下一个人不问「这里为什么是空的」。

## 附带发现（同一条债的一部分）

「真实能力在 `GlobalStandardProps`」这个现象说明：**上游的「服务面」有两种发布方式**——
服务方法（`ctx.foo.bar()`）与 Slot props。契约面目前只表达前者。
第二种要不要表达、怎么表达，是同一件事的另一半，销账时一并定。
