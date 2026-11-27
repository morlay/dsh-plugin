# 判别式行 Config 要靠顶层 `volatile` 或包一层对象才被 `describe` 出来

状态：未销账——等上游 `settings` 的 `volatileForm` 放宽根形状（认相交段与带 tag 的 union）。
位置：`packages/zephyr/zephyr-ui/src/client/schema-form/controller.ts`（`projectRoot`）对 `vendor/deepseek-harness/packages/settings/settings/src/schema.ts`（`volatileForm`）与 `vendor/deepseek-harness/vendor/schemastery/src/index.ts`（`validateVolatileSchema`）。

**现象**

判别式配置的推荐形状是「共享标记字段 + 各分支 `const` 标记」的 `z.intersect([...])`（或带 tag 的 `z.union`），段值仍是对象。我们这侧已经把它当页面根（`projectRoot`：对象段 / 相交段 / 带 tag 的 union），但 host 的投影窄一档：`volatileForm` 只有两条出路——顶层 `meta.volatile`，或 `type === "object"` 时逐字段挑 volatile 子树。其余根形状返回 `undefined`，`describe()` 于是不列这一行，行注册无从发生：**页面上整行消失，且没有提示**。
分支内部的字段不能单独标 volatile：`validateVolatileSchema` 把 `inner` 与 `list` 成员都标成 blocked，祖先链上再有 volatile 直接抛。

**影响**

- 插件作者写出正确的判别式 schema 却看不到页面，第一反应会当成我们的 bug（没有日志、没有界面提示）；
- 顶层 `.volatile()` 是可行变通：`isVolatilePath` 对 volatile 之下任何路径放行，代价是**整段**可编辑（连接串、部署路径也跟着上页面），判据从「逐字段」退化成「整段」。

**触发条件**

写判别式 / 非对象根的行 Config 之前：先决定包一层 `z.object` 还是整段 `.volatile()`，并在这一行写出为什么。

**销账条件**

Done when：上游 `volatileForm` 能投影非对象根（相交段 / 带 tag 的 union）里的 volatile 子树——届时[设计 按 schema 自动生成行配置表单](../designs/20260924-schema自动生成行配置表单与字段槽注入.md)的「可调项上页面的判据」只剩我们自己的那条，也不再需要提示 `.volatile()` 变通。

**为什么现在不能改**

上游两份代码只读（`vendor/**`）；「这一行要不要出现在页面上」是 host 的决定，我们替它在客户端投影等于造第二份语义——两处判据不同宽，改任何一侧都得同时看另一侧，误读成本比变通高。
