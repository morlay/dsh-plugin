# packages/dsh-bundle —— bundle 层

> 判断一个东西属不属于这一层，只问一句：**它是不是「把我们的扩展反向转换成 dsh 能装的插件」的那层翻译？**
> 是 → 这里。不是 → 扩展归 `packages/agent-ex/`，机制归 `packages/zephyr/`，业务归 `packages/agent/`。

本层把扩展的行与浏览器面**反向**转换成 dsh 的插件：`dsh.bundle.patch`（宿主行声明）与 `dsh.client`（浏览器半声明）两份声明喂给 dsh 的 Loader。
**只声明与接线，不实现业务** —— 域契约、默认实现、装配机制、部署值都不归这里。

## 四条红线

**① 不实现业务。** 一个 bundle 的 `src` 只有 `dsh-bundle.ts`（行入口）与 `dsh-bundle.client.ts`（浏览器半入口，没有就不建）；
行来自扩展包的 `provideXxx()`，这里不写服务、不写契约、不写 class。

**② 一个 bundle 只转一个扩展。** 不许一个 bundle 装两个扩展，也不许 import 别的扩展包 —— 那会让「装谁」变成一条隐式依赖。

**③ 上游只取一处：dsh 自己的 home。** dsh 的 profile 里没有部署参数的装配面，所以 `AppEnv` 的 `dataDir` / `profileDir`
由这里用 `@deepseek-ai/dsh-home-paths` 的 `dshHomePath()` 给；除此之外不引任何 `@deepseek-ai/*`、不读 `process.env`。

**④ `inject` 只列本 bundle 之外的服务。** 列上自己发布的服务 = 等自己 = fiber 永远不激活，没有报错、功能静默缺失。

## 判据（可执行的那部分）

**① 只声明与接线**：

```sh
rg -n 'class |implements |extends ' packages/dsh-bundle -g '*.ts'     # 必须零命中
ls packages/dsh-bundle/*/src/*.ts                                     # 只许上面两种文件名
```

**② 一个 bundle 一个扩展**（`better-session` 转 `session-rdb`，其余同名；**目录名 = 包名去 scope**，`just audit` 判）：

```sh
rg -n 'from "@morlay/(agent-use|session-rdb|session-mode|configurable-sandbox)' packages/dsh-bundle -g '*.ts'
# 逐行核：每个命中行的包名必须是所在 bundle 那一个扩展；出现第二个扩展包名即违规。
```

**③ 上游只许 dsh 的 home**：

```sh
rg -n 'from "@deepseek-ai/' packages/dsh-bundle -g '*.ts'   # 只许 @deepseek-ai/dsh-home-paths（现状 3 处）
rg -n 'process\.env' packages/dsh-bundle -g '*.ts'          # 必须零命中
```

**④ 两份声明成对**（`dsh.client` 只在该包有 `clientProviders()` 时存在）：

```sh
grep -c '"patch":' packages/dsh-bundle/*/package.json      # 每个 1
grep -l '"client":' packages/dsh-bundle/*/package.json     # 只有 better-session / dsh-session-mode-profile
ls packages/dsh-bundle/*/src/dsh-bundle.client.ts | wc -l   # 2，与上一条的包集合相同
```

**⑤ 自足**：`pnpm exec vitest run packages/dsh-bundle` —— `clientProviders()` 能单独 boot，缺口只落在上游 client 行会提供的服务上，
`inject` 正好覆盖这些缺口且与自装不相交（`src/__tests__/self-sufficiency.spec.ts` 的四条用例）。

## 记录

这一层没有 `.agents/`。事实在四处：[系统设计第二 / 七节](../../.agents/designs/20260917-系统设计.md#二分层与依赖)（依赖箭头、bundle 行的拥有 / 不拥有）；
每份 [`src/dsh-bundle.ts`](./better-session/src/dsh-bundle.ts) 与 [`src/dsh-bundle.client.ts`](./better-session/src/dsh-bundle.client.ts) 的头注（patch 行 / client 行、
`inject` 为什么只列外部服务）；各包 `package.json` 的两份声明；`self-sufficiency.spec.ts` 的头注。要立层设计就用 `packages/dsh-bundle/.agents/designs/`。
记录格式与 home 规则见[仓库根规则](../../AGENTS.md)，这里不重复。
