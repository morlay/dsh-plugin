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
- **想加实验包就自己装**：例如上游的 timeline（任务树 / 进度条 / 定时报告，
  `@deepseek-ai/dsh-timeline`）—— 它自己在 `packages/experimental/`，**experimental、无稳定性承诺**，
  所以本部署**默认不带**（`entrypoint.sh` 的安装清单只装 `@morlay/*` 那四个 bundle）：

  ```sh
  docker exec dsh-dsh-web-1 node /app/node_modules/@deepseek-ai/dsh/lib/bin.js \
    plugin --profile web add @deepseek-ai/dsh-timeline
  ```

  上游 patch 自己 insert 行，不需要改装配面。注意它会改写 profile 清单，下次 `entrypoint` 的版本判据
  仍按 `@morlay/*` 四个包判——timeline 的版本跟 `DEEPSEEK_HARNESS_VERSION` 走，两者互不影响。

- **TS 加载**：不装 TS 加载器——发布包里对上游 `./src/*` 子路径的引用已在构建期内联
  （[设计：npm 发布线](../../.agents/designs/20261118-npm发布线.md)）。
- **`target/` 是运行时产物**（gitignore）：compose 把 `DSH_HOME` 挂在 **`target/.dsh`**——会话库、profile、
  pnpm store 都在里面；要回到全新安装只删 `profiles/web/node_modules`（见下两节），别删整个目录。**`target/` 下只该有 `.dsh`**：
  早期有人手动 `docker run -v …/target/home:/dsh` 留下过一份同名 `DSH_HOME`，两个目录并存时下一个人
  必然挑错——挑中旧库还会在启动时报「库结构与表定义漂移」。那份 `target/home` 已删，别再把它当挂载点。

## 验之前：容器里装的是不是刚发的

`target/.dsh/profiles/web/node_modules` 是**上次 bootstrap 的快照**。entrypoint 按**版本**判它能不能用：
四个 `@morlay/*` 在清单里的版本、以及 `node_modules` 里装的版本，都对上 `ZEPHYR_VERSION` 才跳过安装；
任一个对不上就四个一起重装（实测一次 ~12s，版本没变时启动不花这笔时间）。所以**发了新版本、把
`ZEPHYR_VERSION` 改成它**，`just dsh up` 自己就会换掉旧快照 —— 按包名判（旧写法）的话，装过一次就
永远跳过，容器一直跑旧内容，表现是「修了但真机没变」，而源码、产物、发布线都对。

**版本号答不了「同版本重发」**：本地 registry 允许同版本覆盖发布（`--force-republish`），新旧内容都叫
`0.2.0-alpha.0`。那时清单与模块的版本都对得上，entrypoint 不会重装；而 `pnpm add` 见 lockfile 命中会
跳过解析、从 store 复用旧 tarball —— **只清 `.pnpm` 不够**。要比内容：

```sh
PKG=session-mode; VER=0.2.0-alpha.0
curl -s -o /tmp/p.tgz "http://127.0.0.1:7677/@morlay/$PKG/-/$PKG-$VER.tgz"
tar xzf /tmp/p.tgz -C /tmp && shasum -a 256 /tmp/package/dist/ui.mjs
docker exec dsh-dsh-web-1 shasum -a 256 "/dsh/profiles/web/node_modules/@morlay/$PKG/dist/ui.mjs"
```

两个 sha256 相同 = 容器装的就是刚发的那份；不同 = 重装。同版本重发要重装就删**锁 + 模块**
（只删模块没用：lockfile 命中会跳过解析，store 再把旧 tarball 复用回来），重装只动包、不动库：

```sh
rm -rf apps/dsh/target/.dsh/profiles/web/node_modules/@morlay
rm -rf apps/dsh/target/.dsh/profiles/web/node_modules/.pnpm
rm -f  apps/dsh/target/.dsh/profiles/web/pnpm-lock.yaml
just dsh up                                   # entrypoint 发现版本对不上 -> 四个一起重装
```

**或者干脆发新版本**（`just publish-npm` + 改 `ZEPHYR_VERSION`）：这条什么都不用删，也是本地验发布线的正路。

## 删东西之前：先 `ls -la`

`apps/dsh/target/` 是 gitignore 的，但**里面有真数据** —— **gitignore ≠ 可以删**。
`rm -rf` 只对「能说出怎么重建」的东西用：

| 东西                        | 能重建吗 | 怎么重建                 |
| --------------------------- | -------- | ------------------------ |
| `profiles/web/node_modules` | 能       | entrypoint 自举重装      |
| `.pnpm-store`               | 能       | 重新下载                 |
| `sessions/sessions.sqlite`  | **不能** | 用户的会话，删了就是删了 |

所以动手前先 `ls -la apps/dsh/target/.dsh`：看见 `*.sqlite` 就**不要** `rm -rf` 整个目录。
