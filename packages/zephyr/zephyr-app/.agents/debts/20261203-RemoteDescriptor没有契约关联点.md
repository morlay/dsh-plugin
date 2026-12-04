# `remoteDescriptor(load)` 没有契约关联点：一个 remote 属于哪个端点组只有命名在表达

状态：**已销账**（`remoteDescriptor` 与 `RemoteDescriptor` 多值令牌已删除，职责被 `@RemoteGroup` 的
`descriptor` / `loadDescriptor` 吸收——见下方「销账记录」）。
范围：`packages/zephyr/zephyr-app/src/api-remotes/remote-descriptor.contract.ts`（已删）。
非目标：宿主侧那张表（`typert.remotes.register(<上游 REMOTE>)`）。那是**另一个机制**：它把端点调用描述登记进
`typert` 注册表（`MuxServer` 判流式、gateway 走严格校验），与本文这条多值令牌没有交叉。
关联：[客户端资源的联邦式预编译](../designs/20261013-客户端资源的联邦式预编译.md) ·
[一个声明面与一个消费入口](../designs/20261206-remote组的一个声明面与一个消费入口.md) ·
[端点三面的文件名（判据）](../../../../../devpackages/devkit/.agents/standards/how-to-verify.md#④-端点三面的文件名按组名对齐)

## 事实（当时的形态）

`remoteDescriptor(load)` 只交出**一个 import**：

```ts
export function remoteDescriptor(load: () => Promise<unknown>): RemoteDescriptorEntry {
  return { provide: RemoteDescriptor, useValue: { load } };
}
```

「这条 remote 属于哪个 endpoint 组」因此没有任何机器可读的出处：

- **装配**：`mountRemotes` 把模块 `$mount` 起来就完事，不问它声明了哪些方法、也不问我们打算提供哪些；
- **审计**：`devkit audit` 的端点认领差集只能把 `remoteDescriptor(...)` 记成 `spec:<说明符>`，组名要等汇总器按上游包解析；
- **规范**：`src/{endpoint,server,ui}/<组>.endpoint*.ts` 这条命名判据只能按「类」认组名（`@RemoteGroup` / `extends`），
  对「一条只有 `load` 的行」无能为力——它连类都没有。

后果不是理论上的：`llm` 组曾经因此有三份声明（上游 controller 一份、我们的契约类一份、我们的转发实现一份），
其中「契约上没写 `parameters`」那一处让 descriptor 编出 `{ request }`，网关按上游 descriptor 校验直接
`gateway/arguments-invalid: missing "settingsNs"`。两边**没有任何一处**能自动比出「这份 descriptor 与那个契约不一样」。

## 销账记录（怎么消掉的）

不是给 `RemoteDescriptor` 加 `contract` 字段（那时的备选），而是**整条机制退场**：

1. descriptor 的来源搬进 `@RemoteGroup` 的参数对象，写在**契约类**上（两端共用面）：
   `@RemoteGroup({ name, descriptor })` 或 `@RemoteGroup({ name, loadDescriptor })`——
   组名与 wire descriptor 在**同一行**声明，那条「契约关联点」就是这个装饰器本身；
2. 消费集中到 `RemoteGroupsDefault`（`src/api-remotes/remote-groups.service.ts`）：
   `registerRemoteGroup` 执行面 + `Remote.$mount` API 面一处读完，装配面只剩 `provideRemoteGroups()` 一行；
3. `remoteDescriptor()` / `RemoteDescriptor` 多值令牌 / `mountRemotes` / `RemoteDescriptorEntry` **全部删除**
   （见 `src/index.ts` 与 `src/client/index.ts` 的出口）。业务代码零调用点后删的。

原「销账条件 2」的两处判据现在落在这里：

- 「descriptor 方法面 ⊇ 契约方法面」：`src/__tests__/remote-groups.spec.ts`（假组闭环，`handlers.invoke` 通）
  与 `src/__tests__/remote-contract-methods.spec.ts`（契约与上游方法集双向相等）；
- 审计：`devkit audit` 的端点认领差集改看「契约上的 `@RemoteGroup` + 装配清单装没装 `provideRemoteGroups()`」。