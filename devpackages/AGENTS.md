# devpackages/ —— 工具链层

> 判断一个东西属不属于这层，只问一句：**它是「判据、生成物」，还是「构建期写回」？**
> 是 → 这里。产品行为归各产品包，发布集合与版本归仓库根规则。

本层出三样东西：**判据**（`just audit` → `devkit audit`）、**生成物**（`dts-prepare` 的声明树、`typert-generator` 的类型产物）、
**构建期清单写回**（`devkit build` 写各包 `exports` 与 `dist`）。**不拥有产品行为与发布面**：三个包 `private`，不进发布集合，也不被产品包 import。
上游同步执行器住技能目录（[`.agents/skills/zephyr-upstream-sync/`](../.agents/skills/zephyr-upstream-sync/SKILL.md)），不在这里。

## 三条红线

**① 生产代码不 import 任何产品包。** 本层只读清单与源码（AST、`package.json`、文件路径）；测试里借 `@morlay/zephyr/testing` 是唯一例外。
判据一改全仓绿红同时变 —— 改动先说清「改哪条判据、谁会变红、基线动不动」，再动代码。

**② 工具链不进发布面，也不被产品包依赖。** 产品包只在 `scripts` 里按命令调它（`pnpm exec devkit build`），不在 `dependencies` 里依赖它。

**③ 生成物不手改。** 声明树、类型产物、`dist`、清单写回都由命令生成：手改会被下一次 `just dts` / `just build` 覆盖，
而且在两次生成之间留一个没有出处的差异。

## 判据（可执行的那部分）

**① 不依赖产品实现、不 import 上游**：

```sh
rg -n 'from "@morlay/' devpackages -g '*.ts' | grep -v __tests__   # 必须零命中
rg -n 'from "@deepseek-ai/' devpackages -g '*.ts'                  # 必须零命中：上游源码面按路径读，不 import
```

**② 不进发布面**：`grep -c '"private": true' devpackages/*/package.json`（每个 1）。

**③ 判据优先于规范文本**：「能机械检查的规则必须做成工具，不靠文档约束」（[仓库根规则](../AGENTS.md)）。
本层已有的判据清单见 `devkit audit`；**新写进 `standards/` 的判据，先问一句「能不能做成一条会红的检查」**——
能就做成规则，只在做不成（要靠判断）时才写「评审人工」。反例：注释规范曾经只能靠人记，
于是三条错注释（都陈述了不成立的事实）活到真机上才被发现。

**④ 判据可复现**（同一 HEAD、同一命令、同一结论）：

```sh
just audit                                    # 结构性判据的唯一入口（逐包跑、根上汇总，有违规退出 1）
just audit > /tmp/a1 2>&1; just audit > /tmp/a2 2>&1
diff <(sort /tmp/a1) <(sort /tmp/a2)          # 必须无差异：比排序后的条目集合（行序由并发完成时序决定）
```

**⑤ 生成物可复现**：`just dts && just build` 之后 `git status --porcelain` 里没有 dist / 声明树差异。

**⑥ 上游工作树没被手改**：`git status --porcelain vendor/` 必须为空（改上游只走同步链路）。

**⑦ 包级 spec**：`pnpm exec vitest run devpackages`。

红的项是不是「本层坏了」，看两件事：条目集合可复现；每一项的规则家在
[`devkit`](./devkit/.agents/designs/20261118-构建与审计.md) 与[根规范](../.agents/standards/how-to-verify.md)。

## 记录

层记录在 [`./.agents/designs/`](./.agents/designs/)：[工具链层的边界原文](./.agents/designs/20261113-工具链层.md)（三块各拥有什么、判据名归谁、与上游只读副本的关系）。
包级：[`devkit/.agents/`](./devkit/.agents/)（设计[构建与审计](./devkit/.agents/designs/20261118-构建与审计.md)、ADR、债
[没有类型检查门](./devkit/.agents/debts/20261127-没有类型检查门.md)（已销账：oxlint 本就带 `typeCheck`；里面留着两套检查的覆盖差清单）、规范 `how-to-verify.md`）·
[`typert-generator/.agents/`](./typert-generator/.agents/)（设计[AST 合成 typert 产物](./typert-generator/.agents/designs/20261016-AST合成typert产物.md) 与规范）；
`dts-prepare` 只有实现，不立记录树。记录格式与 home 规则见[仓库根规则](../AGENTS.md)，这里不重复。
