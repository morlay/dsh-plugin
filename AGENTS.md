# AGENTS.md

只做三件事：**去哪读、谁负责、事实写哪**。判据与细节一律下沉到 `.agents/standards/` 或 `adrs/` —— 这份文件每次都会被加载，越短越好；一份 `AGENTS.md` 一屏（≤60 行）是上限。

**能机械检查的规则必须做成工具，不靠文档约束。**写进 `standards/` 的每条判据，先问一句「能不能做成一条会红的检查」—— 能就做成 `just audit` / `just lint` 里的规则，只在做不成（要靠判断）时才写「评审人工」。

## 必读

- 命令与版本：[`justfile`](./justfile)（`just --list`）· [`mise.toml`](./mise.toml)
- 记录树的布局与命名：[`.agents/README.md`](./.agents/README.md)
- 术语与上下文边界：[`.agents/GLOSSARY-MAP.md`](./.agents/GLOSSARY-MAP.md)
- 规范（如何写 / 如何验证）：本层 `.agents/standards/`
- 设计、决策与债：本层 `.agents/{designs,adrs,debts}/`
- 带队友干活：[`TEAMMATES.md`](./TEAMMATES.md)

## 域与 owner

**一个 `AGENTS.md` 就是一个域，一个域只有一个 owner。** 没有 `AGENTS.md` 的目录不算域 —— 要么并入某个域，要么先立一份。

| 域        | 由哪份 `AGENTS.md` 定义         | 管什么                                                                             |
| --------- | ------------------------------- | ---------------------------------------------------------------------------------- |
| 根        | 本文件                          | 全仓红线、记录与 home 规则                                                         |
| 框架层    | `packages/zephyr/AGENTS.md`     | `zephyr` · `zephyr-app` · `zephyr-ui` · `zephyr-dev` · `zephyr-cli` · `zephyr-rdb` |
| 能力层    | `packages/agent/AGENTS.md`      | `packages/agent/**`（上游 harness 的核心依赖）                                     |
| 扩展层    | `packages/agent-ex/AGENTS.md`   | `packages/agent-ex/**`（同一令牌的第二实现与追加行）                               |
| bundle 层 | `packages/dsh-bundle/AGENTS.md` | `packages/dsh-bundle/**`（把扩展反向转换成 dsh 的插件声明）                        |
| 装配层    | `apps/AGENTS.md`                | `apps/**`（工作区配置、装配清单、部署值）                                          |
| 工具链层  | `devpackages/AGENTS.md`         | `devpackages/**`（判据、生成物、构建期清单写回）                                   |

- **改动先找域**：改哪个包就看它归哪份 `AGENTS.md`；那份文件里的红线与判据是这一域的唯一权威，别处不重复。
- **跨域只报不改**：在 A 域发现属于 B 域的问题，报给 B 的 owner —— 自己横跨两个域去改，就是「按 ticket 派活」的病根。
- **派活先看依赖**：无依赖并行；有依赖就等被依赖的那件收口，别让下游拿上游的半成品下结论。

依赖箭头见[系统设计第二节](./.agents/designs/20260917-系统设计.md#二分层与依赖)：依赖只向下，反向 import 即错。

## 红线

- 上游 `@deepseek-ai/*` **不可修改**：`vendor/**` 只读，要改行为就包一层（[上游同步技能](./.agents/skills/zephyr-upstream-sync/SKILL.md)）。
- 发布只能由 `just publish`（CI 发 GitHub Packages）或 `just publish-npm`（本地 / npmjs）发起，**不许自己拼 `pnpm publish`**。
  通道、地址、覆盖重发、dist-tag、bump 前确认 —— 全在[交付与发布](./.agents/standards/how-to-verify.md#交付与发布)。

## 记录与 home

一个事实只有一个 home：写之前先找它现在在哪，**找到就改那一份**，找不到才新建；别处要用就链接过去。

| 你要写的事实                   | home                                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| 词是什么意思                   | 它被定义的那个包或层 `.agents/GLOSSARY.md`；定义权见 [`.agents/GLOSSARY-MAP.md`](./.agents/GLOSSARY-MAP.md) |
| 代码与包怎么写 / 怎么验证      | 改动所属层的 `.agents/standards/`                                                                           |
| 设计与取舍（跨包跨层或改边界） | 改动所属层的 `.agents/designs/`                                                                             |
| 难逆的决策与理由               | 同层 `.agents/adrs/`                                                                                        |
| 等上游 / 等外部的债            | 同层 `.agents/debts/`（自家代码能改就改 —— [判据](./.agents/standards/record-format.md)）                   |
| 包 / 应用的门面与用法          | 该包的 `README.md`                                                                                          |
| 规格、票据、实施笔记           | 临时产物目录（`.scratch/`，不进仓库）                                                                       |
