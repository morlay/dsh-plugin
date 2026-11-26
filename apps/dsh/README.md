# dsh web（容器）

用发布线上的 `@deepseek-ai/dsh` 起 Web UI，并装上 `agent-ex` 的四个 bundle
（`agent-use` / `better-session` / `configurable-sandbox` / `session-mode`）。
验的是「发布出去的东西能不能装成产品」，不是 workspace 源码。

```sh
docker compose -f tool/npr/compose.yml up -d   # 本地 registry（verdaccio，同时代理 npmjs）
just dsh up                                    # 构建 + 起（构建由 compose 负责）
```

- **版本怎么取**：`DEEPSEEK_HARNESS_VERSION` 跟 [`mise.toml`](../../mise.toml) 的上游锁定版本；`ZEPHYR_VERSION`
  是 `@morlay/*` 的发布版本（各包 `package.json` 的 `version`）。**先 dry-run，再决定发不发**——
  `just publish-npm --dry-run` 逐包打印「已发布（skip）/ 待发布（publish）」：33 行全 `skip` 就说明发布线
  就是当前 HEAD，**容器不必为它发新版本**；出现 `publish` 行才说明 HEAD 的包还没发布，那时要么退回
  已发布的版本，要么走 `just publish-npm`（要人点头，见 [ADR](../../.agents/adrs/20261118-npmjs发布走本地命令.md)）。
- **registry**：`NPM_REGISTRY`（默认 `http://host.docker.internal:7677/`）。compose 已带
  `extra_hosts: host.docker.internal:host-gateway`；手动 `docker run` 时 Linux 也要
  `--add-host host.docker.internal:host-gateway`。
- **TS 加载**：不装 TS 加载器——发布包里对上游 `./src/*` 子路径的引用已在构建期内联
  （[设计：npm 发布线](../../.agents/designs/20261118-npm发布线.md)）。
- **`target/` 是运行时产物**（gitignore）：compose 把 `DSH_HOME` 挂在 **`target/.dsh`**——会话库、profile、
  pnpm store 都在里面；删掉即回到全新安装（entrypoint 会重新装四个 bundle）。**`target/` 下只该有 `.dsh`**：
  早期有人手动 `docker run -v …/target/home:/dsh` 留下过一份同名 `DSH_HOME`，两个目录并存时下一个人
  必然挑错——挑中旧库还会在启动时报「库结构与表定义漂移」。那份 `target/home` 已删，别再把它当挂载点。
