# @morlay/dsh-setting

设置文档（`settings.toml`）的数据面：读写服务、设置项声明模板与 `settings/*` 端点。
设置机制（schema 注册表与配置文档）在 `@morlay/zephyr-app`；各域自己注册自己的设置项。

## 用法

- 导出：`SettingDeclaration` / `settingRow`（设置项声明与挂载模板）与 `SettingDefault`（`Setting` 服务的默认实现）、`diffTree` / `mergeTree`（用户层与下沿互逆的一对）；`Setting` 契约本身在 `@morlay/zephyr-app`，`./contract` 整份转出那一面。
- 装配函数：`provideSetting()`（`./server`）；`settings/*` 的两端形状（组名、deps 键、方法名）在 `./endpoint`。
- 本包**不装任何 LLM provider**：那是 agent 域的装配。本包也不拥有装配清单。

## 设置视图的三层（schema 默认 → 装配层 → 用户层）

`settings/describe` 的一个命名空间视图有四个数据位，各有各的语义：

| 位        | 是什么                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------- |
| `value`   | 生效值：schema 默认值 ⊕ **装配层**（行 config）⊕ 用户层                                                        |
| `base`    | 装配层：`configure(实现类, patch)` 给的那一份（`@Setting` 的 `settingRow` 在 `onInit` 注册 schema 时一并交出） |
| `user`    | 只有用户自己写过的层；没写过就没有这个键                                                                       |
| `secrets` | schema 声明为 `role('secret')` 的每个位置与「有没有值」；三层里的密钥值都已被抹掉                              |

`base` 这一层不能省：模型页按 `value` 的 `settingsPath` 判「这个 provider 配没配」，缺了它，装配里配好的
provider（如 `llm-pi-ai` 的路由）在设置页永远是「未配置」、只能从「添加」里重配一份。

密钥**只写不读**：`value` / `base` / `user` 都按活的 schemastery 走一遍 `redactSecrets`
（上游 `@deepseek-ai/dsh-settings` 的实现），读回的树里没有密钥值，UI 靠 `secrets` 渲染「已设置 / 未设置」。
写回走 `settings/mutate` 的路径操作（在内存的完整文档上改），不会被抹掉的空值覆盖。

## 落盘载体：`<dataDir>/settings.toml`

编码全部走 `@morlay/zephyr-app` 的 `parseToml` / `stringifyToml`（本包**不持有第二份** TOML 规则）：

- **`null`** 编码成哨兵表 `{ "$zephyr:null" = true }`，读回还原成 `null`。不这么做就会静默丢掉
  `reasoningEfforts.off: null` 这一档（上游语义是「这一档合法，wire 拼写为空」）——那是行为变化，不是格式变化。
- **含换行的字符串**写成多行 `"""…"""`，读回逐字不变（单行转义本来就无损，多行只为人能读、能手改）。
- **坏文件故意吞**：解析失败退到空文档、照常启动，并把原始错误打到 stderr。这条与 `configurable-sandbox`、
  `session-mode` 的既有口径是同一条——配置读不懂时让人起不来，比退到默认更糟。
- **旧 `settings.json` 不迁、不读、不删**：那是用户本地数据，我们只认 toml。

## 用户层只存 diff

`snapshot()` 与落盘的那份文档里，每个命名空间只有**相对 `schema 默认 ⊕ 装配层 base` 的差异**，不是整份生效值。

- **写**：`update` / `replace` / `mutate` 交进来的都是整段生效值，落盘前减掉下沿（`SettingDefault` 的 `storedSection`）。
  减到空 ⇒ 把该命名空间从文档里删掉，不留 `{}`（上游 `removable` / `draft.user` 按「有没有这个键」判断）。
- **读**：`value = schema 默认 ⊕ base ⊕ user`。用户没碰过的字段跟着装配层走——装配层之后改内置定义（provider 路由、schema 默认值），
  重读拿到的就是新定义，不会被用户层里一份等值副本压住。
- **运行期**：`settingRow` 用 `mergeTree` 把用户层合进行 config（不是浅合并）。浅合并会把 `providers` 这类整段换掉，
  装配层配好、用户没碰过的 provider 就从运行期消失。

**数组字段没有 diff**：`mergeTree` 对数组整体替换、不做元素合并，所以数组只能整表进用户层
（装配层 `models = [a, b]`、用户删掉 `b` ⇒ 落盘是 `models = [a]` 的整表）。装配层之后再改这张表里的其它元素会被
这份副本压住——这是 `mergeTree` 既有语义的直接后果，不是缺陷：「装配层改定义、用户层跟着变」只对对象字段成立。

## 设计

包内子域怎么分、契约与行各放哪，见[包内子域拆分与注册抽象](../.agents/designs/20261028-包内子域拆分与注册抽象.md)。
为什么视图要带装配层与密钥脱敏，见[设置视图的 base 层](../.agents/designs/20261122-设置视图带装配层与密钥脱敏.md)。
为什么用户层只存 diff、数组字段的边界在哪，见[用户层只存 diff](../.agents/designs/20261127-用户层只存diff.md)。
为什么 `null` 要用哨兵表编码，见框架层的[TOML 的 null 用哨兵表编码](../../zephyr/zephyr-app/.agents/adrs/20261203-TOML的null用哨兵表编码.md)。
