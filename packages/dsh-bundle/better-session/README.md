# @morlay/better-session

dsh 的**行入口**（bundle 层）：把会话的 RDB 持久化与编辑面装成 dsh 的 bundle 行——上游默认的 jsonl 落盘、
json KV 后端、sqlite 查询与 KV 版投影缓存全部关掉，由 `@morlay/session-rdb` 的行接管。
行清单写在 [`src/dsh-bundle.ts`](./src/dsh-bundle.ts) 的 `rows`（构建时生成 `dist/cordis.patch.yml`），
浏览器半是 [`src/dsh-bundle.client.ts`](./src/dsh-bundle.client.ts)。

## 配 rdb 后端

不给配置时用 sqlite，落在 `<DSH_HOME>/sessions/sessions.sqlite`（`DSH_HOME` 缺省 `~/.dsh`）。
换后端就写**这个 profile 自己的 patch 层** `<DSH_HOME>/profiles/<profile>/cordis.patch.yml`：

```yaml
# postgres
- id: better-session
  config:
    type: postgres
    connectionString: postgres://user:password@127.0.0.1:5432/dsh
    # schema: public                # 可选
    # preparedSessionCacheSize: 4   # 可选：冷会话观察缓存容量（条数），默认 1

# sqlite 的完整写法（与不写 config 相比只多了可调项）
- id: better-session
  config:
    type: sqlite
    path: /var/lib/dsh/sessions.sqlite # 省略时 <DSH_HOME>/sessions/sessions.sqlite
    journalMode: wal # 可选
    busyTimeout: 5000 # 可选（毫秒）
```

两条约束：

- **patch 的 `config` 是整体替换，不是深合并**（上游 `applyPatches` 逐键赋值），所以把所选方言的必填字段写全；
- **形状不在这里定义**：配置类型是 `@morlay/session-rdb` 的 `RdbConfig`（sqlite / postgres 两个方言），
  本包的 `Config` 是它的转出。

## 配置为什么是 `apply` 的第二参

上游 Loader 把 profile 里这一行的 `config` 作为 **`apply(ctx, config)` 的第二参**交给插件
（`vendor/deepseek-harness/vendor/loader/src/config/entry.ts` 的 `registry.plugin(plugin, options.config)`
→ `vendor/deepseek-harness/vendor/cordis/src/fiber.ts` 的 `runtime.callback(this.ctx, config)`）。
上游插件还可以导出 `Config`，但那个键是**校验 schema**（`runtime.Config['~standard'].validate`），
它不负责把配置交给行；本包导出的是 TypeScript 的 `type Config`（编译期擦除，运行期没有 `Config` 键）。

## 判据

```sh
pnpm exec vitest run packages/dsh-bundle
```

- [`src/__tests__/row-config.spec.ts`](./src/__tests__/row-config.spec.ts)：行配置真的落到 `SessionPersistenceRdb` 的 `rowConfig`；
  不给配置时清单与改动前逐项相同；
- [`src/__tests__/self-sufficiency.spec.ts`](./src/__tests__/self-sufficiency.spec.ts)：浏览器半的 `inject` 与自装服务的关系；
- [`src/__tests__/client-remount.spec.ts`](./src/__tests__/client-remount.spec.ts)：client 行的重挂载。
