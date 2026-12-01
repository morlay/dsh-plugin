# @morlay/better-session

dsh 的**行入口**（bundle 层）：把会话的 RDB 持久化与编辑面装成 dsh 的 bundle 行——上游默认的 jsonl 落盘、
json KV 后端、sqlite 查询与 KV 版投影缓存全部关掉，由 `@morlay/session-rdb` 的行接管。

## 装进 profile

`dsh plugin --profile <profile> add "@morlay/better-session"`。装完即用：本包自带的 patch insert 那一行，
**默认值就是 sqlite**，落在 `<DSH_HOME>/sessions/sessions.sqlite`（`DSH_HOME` 缺省 `~/.dsh`）。

## 换后端

改**这个 profile 自己的 patch 层** `<DSH_HOME>/profiles/<profile>/cordis.patch.yml` 里本行的 `config`。
覆盖是**整体替换，不是深合并**：你写的 `config` 就是这一行的全部配置，默认值一个字段都不留，所以两种方言
各自写全、每段都完整可用（各键含义见 [`@morlay/session-rdb` 的用法](../../agent-ex/session-rdb/README.md)）：

```yaml
# postgres
- id: better-session
  config:
    type: postgres
    connectionString: postgres://user:password@127.0.0.1:5432/dsh
    schema: public # 可选，默认 public：DDL / DML / 迁移账本都渲染成 "schema"."表"
    preparedSessionCacheSize: 4 # 可选，默认 1：冷会话观察缓存条数
# sqlite（`type` 与方言绑定，必须写）
- id: better-session
  config:
    type: sqlite
    path: /var/lib/dsh/sessions.sqlite # 省略时 <DSH_HOME>/sessions/sessions.sqlite
    journalMode: wal # 可选，默认 wal
    busyTimeout: 5000 # 可选，默认 5000 毫秒
```

## 哪些值必须写成 `!!js` 表达式

`!!js` 是上游 Loader 的**表达式标量**：**运行时**才求值，作用域是这一行的 loader ctx（`dshHomePath` /
`dshPath` 由上游 app-boot 提供，`process` 是全局）。`path` 与任何落在 `<DSH_HOME>` 下的位置**必须写它**——
字面路径是**写配置那台机器**的路径，换台机器（容器）就没有；其余键（`type` / 连接串 / `schema` / `journalMode` /
`busyTimeout` / 缓存条数）是你定的部署参数，直接写。

```yaml
- id: better-session
  config:
    type: sqlite
    path: !!js dshHomePath('sessions', 'dsh.sqlite') # 正例：运行时按这台机器的 DSH_HOME 拼
    # path: /Users/you/.dsh/sessions/dsh.sqlite      # 反例：写死本机路径，换台机器（容器）就没有这个目录
```

三条边界：**只有 `!!js`，没有 `!js`**（单 `!` 是未知标签，解析期就报 `Unresolved tag: !js`）；**只在 `config`
与 `disabled` 里合法**（`name` / `id` / `inject` 保持字面值，表达式只是普通真值）；**数组值要写成带引号的标量**：`!!js "[...ctx.x.y]"`。
